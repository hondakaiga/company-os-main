/**
 * このファイルは自動生成されます。手で編集しないでください。
 *
 *   DATABASE_URL=postgres://... npm run db:types
 *
 * スキーマ（supabase/migrations）を変更したら再生成してください。
 */

export type Json = string | number | boolean | null | { [key: string]: Json | undefined } | Json[]

export interface Database {
  public: {
    Tables: {
      ai_reviews: {
        Row: {
          organization_id: string
          id: string
          target_type: string
          target_id: string
          provider: string
          model: string
          raw_response: Json | null
          extracted: Json
          accepted: Json | null
          confidence: number | null
          created_at: string
        }
        Insert: {
          organization_id: string
          id?: string
          target_type: string
          target_id: string
          provider: string
          model: string
          raw_response?: Json | null
          extracted: Json
          accepted?: Json | null
          confidence?: number | null
          created_at?: string
        }
        Update: {
          organization_id?: string
          id?: string
          target_type?: string
          target_id?: string
          provider?: string
          model?: string
          raw_response?: Json | null
          extracted?: Json
          accepted?: Json | null
          confidence?: number | null
          created_at?: string
        }
        Relationships: []
      }
      approvals: {
        Row: {
          organization_id: string
          id: number
          target_type: string
          target_id: string
          step_no: number
          approver_id: string
          action: Database['app']['Enums']['approval_action']
          comment: string | null
          acted_at: string
        }
        Insert: {
          organization_id: string
          id?: number
          target_type: string
          target_id: string
          step_no?: number
          approver_id: string
          action: Database['app']['Enums']['approval_action']
          comment?: string | null
          acted_at?: string
        }
        Update: {
          organization_id?: string
          id?: number
          target_type?: string
          target_id?: string
          step_no?: number
          approver_id?: string
          action?: Database['app']['Enums']['approval_action']
          comment?: string | null
          acted_at?: string
        }
        Relationships: []
      }
      audit_logs: {
        Row: {
          organization_id: string
          id: number
          actor_user_id: string | null
          action: string
          target_type: string
          target_id: string | null
          before: Json | null
          after: Json | null
          ip: string | null
          user_agent: string | null
          created_at: string
        }
        Insert: {
          organization_id: string
          id?: number
          actor_user_id?: string | null
          action: string
          target_type: string
          target_id?: string | null
          before?: Json | null
          after?: Json | null
          ip?: string | null
          user_agent?: string | null
          created_at?: string
        }
        Update: {
          organization_id?: string
          id?: number
          actor_user_id?: string | null
          action?: string
          target_type?: string
          target_id?: string | null
          before?: Json | null
          after?: Json | null
          ip?: string | null
          user_agent?: string | null
          created_at?: string
        }
        Relationships: []
      }
      bank_accounts: {
        Row: {
          organization_id: string
          id: string
          label: string
          bank_name: string
          bank_branch: string
          account_type: string
          account_number: string
          account_holder: string
          is_default: boolean
          sort_order: number
          deleted_at: string | null
          created_at: string
          updated_at: string
          created_by: string | null
          updated_by: string | null
        }
        Insert: {
          organization_id: string
          id?: string
          label: string
          bank_name: string
          bank_branch: string
          account_type: string
          account_number: string
          account_holder: string
          is_default?: boolean
          sort_order?: number
          deleted_at?: string | null
          created_at?: string
          updated_at?: string
          created_by?: string | null
          updated_by?: string | null
        }
        Update: {
          organization_id?: string
          id?: string
          label?: string
          bank_name?: string
          bank_branch?: string
          account_type?: string
          account_number?: string
          account_holder?: string
          is_default?: boolean
          sort_order?: number
          deleted_at?: string | null
          created_at?: string
          updated_at?: string
          created_by?: string | null
          updated_by?: string | null
        }
        Relationships: []
      }
      company_policies: {
        Row: {
          organization_id: string
          id: string
          title: string
          description: string | null
          visibility: string
          storage_path: string
          file_name: string
          file_size: number
          file_updated_at: string
          deleted_at: string | null
          created_at: string
          updated_at: string
          created_by: string | null
          updated_by: string | null
        }
        Insert: {
          organization_id: string
          id?: string
          title: string
          description?: string | null
          visibility?: string
          storage_path: string
          file_name: string
          file_size: number
          file_updated_at?: string
          deleted_at?: string | null
          created_at?: string
          updated_at?: string
          created_by?: string | null
          updated_by?: string | null
        }
        Update: {
          organization_id?: string
          id?: string
          title?: string
          description?: string | null
          visibility?: string
          storage_path?: string
          file_name?: string
          file_size?: number
          file_updated_at?: string
          deleted_at?: string | null
          created_at?: string
          updated_at?: string
          created_by?: string | null
          updated_by?: string | null
        }
        Relationships: []
      }
      company_policy_viewers: {
        Row: {
          organization_id: string
          id: string
          policy_id: string
          member_id: string
          created_at: string
          updated_at: string
          created_by: string | null
          updated_by: string | null
        }
        Insert: {
          organization_id: string
          id?: string
          policy_id: string
          member_id: string
          created_at?: string
          updated_at?: string
          created_by?: string | null
          updated_by?: string | null
        }
        Update: {
          organization_id?: string
          id?: string
          policy_id?: string
          member_id?: string
          created_at?: string
          updated_at?: string
          created_by?: string | null
          updated_by?: string | null
        }
        Relationships: []
      }
      departments: {
        Row: {
          organization_id: string
          id: string
          name: string
          parent_id: string | null
          sort_order: number
          deleted_at: string | null
          created_at: string
          updated_at: string
          created_by: string | null
          updated_by: string | null
        }
        Insert: {
          organization_id: string
          id?: string
          name: string
          parent_id?: string | null
          sort_order?: number
          deleted_at?: string | null
          created_at?: string
          updated_at?: string
          created_by?: string | null
          updated_by?: string | null
        }
        Update: {
          organization_id?: string
          id?: string
          name?: string
          parent_id?: string | null
          sort_order?: number
          deleted_at?: string | null
          created_at?: string
          updated_at?: string
          created_by?: string | null
          updated_by?: string | null
        }
        Relationships: []
      }
      email_events: {
        Row: {
          organization_id: string
          id: number
          email_message_id: string
          event: string
          payload: Json | null
          occurred_at: string
        }
        Insert: {
          organization_id: string
          id?: number
          email_message_id: string
          event: string
          payload?: Json | null
          occurred_at?: string
        }
        Update: {
          organization_id?: string
          id?: number
          email_message_id?: string
          event?: string
          payload?: Json | null
          occurred_at?: string
        }
        Relationships: []
      }
      email_messages: {
        Row: {
          organization_id: string
          id: string
          provider: string
          provider_message_id: string | null
          to_addresses: string[]
          cc_addresses: string[]
          bcc_addresses: string[]
          subject: string
          body: string | null
          related_type: string | null
          related_id: string | null
          status: Database['app']['Enums']['email_status']
          error: string | null
          attempt: number
          sent_at: string | null
          created_at: string
          created_by: string | null
        }
        Insert: {
          organization_id: string
          id?: string
          provider?: string
          provider_message_id?: string | null
          to_addresses: string[]
          cc_addresses?: string[]
          bcc_addresses?: string[]
          subject: string
          body?: string | null
          related_type?: string | null
          related_id?: string | null
          status?: Database['app']['Enums']['email_status']
          error?: string | null
          attempt?: number
          sent_at?: string | null
          created_at?: string
          created_by?: string | null
        }
        Update: {
          organization_id?: string
          id?: string
          provider?: string
          provider_message_id?: string | null
          to_addresses?: string[]
          cc_addresses?: string[]
          bcc_addresses?: string[]
          subject?: string
          body?: string | null
          related_type?: string | null
          related_id?: string | null
          status?: Database['app']['Enums']['email_status']
          error?: string | null
          attempt?: number
          sent_at?: string | null
          created_at?: string
          created_by?: string | null
        }
        Relationships: []
      }
      expense_categories: {
        Row: {
          organization_id: string
          id: string
          code: string
          name: string
          is_unknown: boolean
          sort_order: number
          is_active: boolean
          created_at: string
          updated_at: string
          created_by: string | null
          updated_by: string | null
        }
        Insert: {
          organization_id: string
          id?: string
          code: string
          name: string
          is_unknown?: boolean
          sort_order?: number
          is_active?: boolean
          created_at?: string
          updated_at?: string
          created_by?: string | null
          updated_by?: string | null
        }
        Update: {
          organization_id?: string
          id?: string
          code?: string
          name?: string
          is_unknown?: boolean
          sort_order?: number
          is_active?: boolean
          created_at?: string
          updated_at?: string
          created_by?: string | null
          updated_by?: string | null
        }
        Relationships: []
      }
      expenses: {
        Row: {
          organization_id: string
          id: string
          payer_member_id: string | null
          payer_name_other: string | null
          used_on: string | null
          category_id: string
          amount: number
          tax_rate_type: Database['app']['Enums']['tax_rate_type']
          payment_method: Database['app']['Enums']['payment_method']
          description: string
          partner_id: string | null
          partner_name_raw: string | null
          has_receipt: boolean
          note: string | null
          status: Database['app']['Enums']['expense_status']
          submitted_at: string | null
          approved_by: string | null
          approved_at: string | null
          settlement_id: string | null
          deleted_at: string | null
          created_at: string
          updated_at: string
          created_by: string | null
          updated_by: string | null
          is_transport: boolean
          transport_site_id: string | null
          transport_destination: string | null
          transport_route: string | null
          transport_round_trip: boolean | null
        }
        Insert: {
          organization_id: string
          id?: string
          payer_member_id?: string | null
          payer_name_other?: string | null
          used_on?: string | null
          category_id: string
          amount: number
          tax_rate_type: Database['app']['Enums']['tax_rate_type']
          payment_method: Database['app']['Enums']['payment_method']
          description: string
          partner_id?: string | null
          partner_name_raw?: string | null
          has_receipt: boolean
          note?: string | null
          status?: Database['app']['Enums']['expense_status']
          submitted_at?: string | null
          approved_by?: string | null
          approved_at?: string | null
          settlement_id?: string | null
          deleted_at?: string | null
          created_at?: string
          updated_at?: string
          created_by?: string | null
          updated_by?: string | null
          is_transport?: boolean
          transport_site_id?: string | null
          transport_destination?: string | null
          transport_route?: string | null
          transport_round_trip?: boolean | null
        }
        Update: {
          organization_id?: string
          id?: string
          payer_member_id?: string | null
          payer_name_other?: string | null
          used_on?: string | null
          category_id?: string
          amount?: number
          tax_rate_type?: Database['app']['Enums']['tax_rate_type']
          payment_method?: Database['app']['Enums']['payment_method']
          description?: string
          partner_id?: string | null
          partner_name_raw?: string | null
          has_receipt?: boolean
          note?: string | null
          status?: Database['app']['Enums']['expense_status']
          submitted_at?: string | null
          approved_by?: string | null
          approved_at?: string | null
          settlement_id?: string | null
          deleted_at?: string | null
          created_at?: string
          updated_at?: string
          created_by?: string | null
          updated_by?: string | null
          is_transport?: boolean
          transport_site_id?: string | null
          transport_destination?: string | null
          transport_route?: string | null
          transport_round_trip?: boolean | null
        }
        Relationships: []
      }
      files: {
        Row: {
          organization_id: string
          id: string
          provider: Database['app']['Enums']['storage_provider']
          bucket: string | null
          path: string | null
          google_drive_file_id: string | null
          filename: string
          mime_type: string
          size_bytes: number
          sha256: string | null
          width_px: number | null
          height_px: number | null
          color_depth: number | null
          is_color: boolean | null
          dpi_estimated: number | null
          captured_at: string | null
          uploaded_by: string | null
          uploaded_at: string
          created_at: string
        }
        Insert: {
          organization_id: string
          id?: string
          provider: Database['app']['Enums']['storage_provider']
          bucket?: string | null
          path?: string | null
          google_drive_file_id?: string | null
          filename: string
          mime_type: string
          size_bytes: number
          sha256?: string | null
          width_px?: number | null
          height_px?: number | null
          color_depth?: number | null
          is_color?: boolean | null
          dpi_estimated?: number | null
          captured_at?: string | null
          uploaded_by?: string | null
          uploaded_at?: string
          created_at?: string
        }
        Update: {
          organization_id?: string
          id?: string
          provider?: Database['app']['Enums']['storage_provider']
          bucket?: string | null
          path?: string | null
          google_drive_file_id?: string | null
          filename?: string
          mime_type?: string
          size_bytes?: number
          sha256?: string | null
          width_px?: number | null
          height_px?: number | null
          color_depth?: number | null
          is_color?: boolean | null
          dpi_estimated?: number | null
          captured_at?: string | null
          uploaded_by?: string | null
          uploaded_at?: string
          created_at?: string
        }
        Relationships: []
      }
      integrations: {
        Row: {
          organization_id: string
          id: string
          provider: string
          is_enabled: boolean
          config: Json
          secret_ref: string | null
          created_at: string
          updated_at: string
          updated_by: string | null
        }
        Insert: {
          organization_id: string
          id?: string
          provider: string
          is_enabled?: boolean
          config?: Json
          secret_ref?: string | null
          created_at?: string
          updated_at?: string
          updated_by?: string | null
        }
        Update: {
          organization_id?: string
          id?: string
          provider?: string
          is_enabled?: boolean
          config?: Json
          secret_ref?: string | null
          created_at?: string
          updated_at?: string
          updated_by?: string | null
        }
        Relationships: []
      }
      invoice_counters: {
        Row: {
          organization_id: string
          year: number
          doc_type: string
          last_number: number
          updated_at: string
        }
        Insert: {
          organization_id: string
          year: number
          doc_type?: string
          last_number?: number
          updated_at?: string
        }
        Update: {
          organization_id?: string
          year?: number
          doc_type?: string
          last_number?: number
          updated_at?: string
        }
        Relationships: []
      }
      invoice_items: {
        Row: {
          organization_id: string
          id: string
          invoice_id: string
          line_no: number
          name: string
          quantity: number
          unit_price: number
          tax_rate: number
          line_amount: number
          created_at: string
        }
        Insert: {
          organization_id: string
          id?: string
          invoice_id: string
          line_no: number
          name: string
          quantity: number
          unit_price: number
          tax_rate: number
          line_amount: number
          created_at?: string
        }
        Update: {
          organization_id?: string
          id?: string
          invoice_id?: string
          line_no?: number
          name?: string
          quantity?: number
          unit_price?: number
          tax_rate?: number
          line_amount?: number
          created_at?: string
        }
        Relationships: []
      }
      invoice_payments: {
        Row: {
          organization_id: string
          id: string
          invoice_id: string
          paid_on: string
          amount: number
          method: string | null
          note: string | null
          voided_at: string | null
          voided_by: string | null
          void_reason: string | null
          created_at: string
          updated_at: string
          created_by: string | null
          updated_by: string | null
        }
        Insert: {
          organization_id: string
          id?: string
          invoice_id: string
          paid_on: string
          amount: number
          method?: string | null
          note?: string | null
          voided_at?: string | null
          voided_by?: string | null
          void_reason?: string | null
          created_at?: string
          updated_at?: string
          created_by?: string | null
          updated_by?: string | null
        }
        Update: {
          organization_id?: string
          id?: string
          invoice_id?: string
          paid_on?: string
          amount?: number
          method?: string | null
          note?: string | null
          voided_at?: string | null
          voided_by?: string | null
          void_reason?: string | null
          created_at?: string
          updated_at?: string
          created_by?: string | null
          updated_by?: string | null
        }
        Relationships: []
      }
      invoices: {
        Row: {
          organization_id: string
          id: string
          invoice_number: string | null
          sequence_number: number | null
          issue_year: number
          partner_id: string
          bill_to_snapshot: Json
          issue_date: string
          due_date: string
          subject: string
          status: Database['app']['Enums']['invoice_status']
          subtotal_10: number
          tax_10: number
          subtotal_8: number
          tax_8: number
          subtotal_exempt: number
          total: number
          tax_round: string
          scheduled_at: string | null
          approved_by: string | null
          approved_at: string | null
          sent_at: string | null
          sent_by: string | null
          pdf_file_id: string | null
          corrects_invoice_id: string | null
          discarded_at: string | null
          discard_reason: string | null
          note: string | null
          created_at: string
          updated_at: string
          created_by: string | null
          updated_by: string | null
          recipients: string[]
          cc: string[]
          requested_send_mode: string
          requested_send_at: string | null
          send_error: string | null
          send_attempts: number
          last_send_attempt_at: string | null
          bank_account_id: string | null
          bank_snapshot: Json | null
        }
        Insert: {
          organization_id: string
          id?: string
          invoice_number?: string | null
          sequence_number?: number | null
          issue_year: number
          partner_id: string
          bill_to_snapshot: Json
          issue_date: string
          due_date: string
          subject: string
          status?: Database['app']['Enums']['invoice_status']
          subtotal_10?: number
          tax_10?: number
          subtotal_8?: number
          tax_8?: number
          subtotal_exempt?: number
          total?: number
          tax_round: string
          scheduled_at?: string | null
          approved_by?: string | null
          approved_at?: string | null
          sent_at?: string | null
          sent_by?: string | null
          pdf_file_id?: string | null
          corrects_invoice_id?: string | null
          discarded_at?: string | null
          discard_reason?: string | null
          note?: string | null
          created_at?: string
          updated_at?: string
          created_by?: string | null
          updated_by?: string | null
          recipients?: string[]
          cc?: string[]
          requested_send_mode?: string
          requested_send_at?: string | null
          send_error?: string | null
          send_attempts?: number
          last_send_attempt_at?: string | null
          bank_account_id?: string | null
          bank_snapshot?: Json | null
        }
        Update: {
          organization_id?: string
          id?: string
          invoice_number?: string | null
          sequence_number?: number | null
          issue_year?: number
          partner_id?: string
          bill_to_snapshot?: Json
          issue_date?: string
          due_date?: string
          subject?: string
          status?: Database['app']['Enums']['invoice_status']
          subtotal_10?: number
          tax_10?: number
          subtotal_8?: number
          tax_8?: number
          subtotal_exempt?: number
          total?: number
          tax_round?: string
          scheduled_at?: string | null
          approved_by?: string | null
          approved_at?: string | null
          sent_at?: string | null
          sent_by?: string | null
          pdf_file_id?: string | null
          corrects_invoice_id?: string | null
          discarded_at?: string | null
          discard_reason?: string | null
          note?: string | null
          created_at?: string
          updated_at?: string
          created_by?: string | null
          updated_by?: string | null
          recipients?: string[]
          cc?: string[]
          requested_send_mode?: string
          requested_send_at?: string | null
          send_error?: string | null
          send_attempts?: number
          last_send_attempt_at?: string | null
          bank_account_id?: string | null
          bank_snapshot?: Json | null
        }
        Relationships: []
      }
      line_accounts: {
        Row: {
          organization_id: string
          id: string
          member_id: string
          line_user_id: string | null
          display_name: string | null
          status: Database['app']['Enums']['line_account_status']
          link_code: string | null
          link_code_expires_at: string | null
          linked_at: string | null
          unlinked_at: string | null
          blocked_at: string | null
          created_at: string
          updated_at: string
          created_by: string | null
          updated_by: string | null
        }
        Insert: {
          organization_id: string
          id?: string
          member_id: string
          line_user_id?: string | null
          display_name?: string | null
          status?: Database['app']['Enums']['line_account_status']
          link_code?: string | null
          link_code_expires_at?: string | null
          linked_at?: string | null
          unlinked_at?: string | null
          blocked_at?: string | null
          created_at?: string
          updated_at?: string
          created_by?: string | null
          updated_by?: string | null
        }
        Update: {
          organization_id?: string
          id?: string
          member_id?: string
          line_user_id?: string | null
          display_name?: string | null
          status?: Database['app']['Enums']['line_account_status']
          link_code?: string | null
          link_code_expires_at?: string | null
          linked_at?: string | null
          unlinked_at?: string | null
          blocked_at?: string | null
          created_at?: string
          updated_at?: string
          created_by?: string | null
          updated_by?: string | null
        }
        Relationships: []
      }
      line_messages: {
        Row: {
          organization_id: string
          id: string
          line_account_id: string | null
          event_type: string
          body: string
          status: Database['app']['Enums']['line_message_status']
          reason: string | null
          sent_at: string | null
          created_at: string
        }
        Insert: {
          organization_id: string
          id?: string
          line_account_id?: string | null
          event_type: string
          body: string
          status: Database['app']['Enums']['line_message_status']
          reason?: string | null
          sent_at?: string | null
          created_at?: string
        }
        Update: {
          organization_id?: string
          id?: string
          line_account_id?: string | null
          event_type?: string
          body?: string
          status?: Database['app']['Enums']['line_message_status']
          reason?: string | null
          sent_at?: string | null
          created_at?: string
        }
        Relationships: []
      }
      member_payroll_profiles: {
        Row: {
          organization_id: string
          id: string
          member_id: string
          birth_date: string | null
          social_insurance: boolean
          employment_insurance: boolean
          standard_monthly: number | null
          withholding_column: string
          dependents: number
          resident_tax_june: number
          resident_tax_monthly: number
          contract_withholding: string
          created_at: string
          updated_at: string
          created_by: string | null
          updated_by: string | null
          health_prefecture: string | null
          is_officer: boolean
          non_resident: boolean
          commute_method: string
          commute_distance_km: number | null
          commute_transit_monthly: number
          commute_parking_monthly: number
          social_acquired_on: string | null
          social_lost_on: string | null
          standard_history: Json
          leaves: Json
          resident_tax_table: Json
          employment_type: string | null
          registration_number: string | null
          trade_name: string | null
          name_kana: string | null
          gender: string | null
          address: string | null
          hired_on: string | null
          retired_on: string | null
          resident_city: string | null
          payee_account: Json | null
        }
        Insert: {
          organization_id: string
          id?: string
          member_id: string
          birth_date?: string | null
          social_insurance?: boolean
          employment_insurance?: boolean
          standard_monthly?: number | null
          withholding_column?: string
          dependents?: number
          resident_tax_june?: number
          resident_tax_monthly?: number
          contract_withholding?: string
          created_at?: string
          updated_at?: string
          created_by?: string | null
          updated_by?: string | null
          health_prefecture?: string | null
          is_officer?: boolean
          non_resident?: boolean
          commute_method?: string
          commute_distance_km?: number | null
          commute_transit_monthly?: number
          commute_parking_monthly?: number
          social_acquired_on?: string | null
          social_lost_on?: string | null
          standard_history?: Json
          leaves?: Json
          resident_tax_table?: Json
          employment_type?: string | null
          registration_number?: string | null
          trade_name?: string | null
          name_kana?: string | null
          gender?: string | null
          address?: string | null
          hired_on?: string | null
          retired_on?: string | null
          resident_city?: string | null
          payee_account?: Json | null
        }
        Update: {
          organization_id?: string
          id?: string
          member_id?: string
          birth_date?: string | null
          social_insurance?: boolean
          employment_insurance?: boolean
          standard_monthly?: number | null
          withholding_column?: string
          dependents?: number
          resident_tax_june?: number
          resident_tax_monthly?: number
          contract_withholding?: string
          created_at?: string
          updated_at?: string
          created_by?: string | null
          updated_by?: string | null
          health_prefecture?: string | null
          is_officer?: boolean
          non_resident?: boolean
          commute_method?: string
          commute_distance_km?: number | null
          commute_transit_monthly?: number
          commute_parking_monthly?: number
          social_acquired_on?: string | null
          social_lost_on?: string | null
          standard_history?: Json
          leaves?: Json
          resident_tax_table?: Json
          employment_type?: string | null
          registration_number?: string | null
          trade_name?: string | null
          name_kana?: string | null
          gender?: string | null
          address?: string | null
          hired_on?: string | null
          retired_on?: string | null
          resident_city?: string | null
          payee_account?: Json | null
        }
        Relationships: []
      }
      organization_licenses: {
        Row: {
          organization_id: string
          id: string
          license_key: string
          features: string[]
          note: string | null
          revoked_at: string | null
          created_at: string
          updated_at: string
          created_by: string | null
          updated_by: string | null
        }
        Insert: {
          organization_id: string
          id?: string
          license_key: string
          features: string[]
          note?: string | null
          revoked_at?: string | null
          created_at?: string
          updated_at?: string
          created_by?: string | null
          updated_by?: string | null
        }
        Update: {
          organization_id?: string
          id?: string
          license_key?: string
          features?: string[]
          note?: string | null
          revoked_at?: string | null
          created_at?: string
          updated_at?: string
          created_by?: string | null
          updated_by?: string | null
        }
        Relationships: []
      }
      organization_members: {
        Row: {
          organization_id: string
          id: string
          user_id: string | null
          invited_email: string
          display_name: string | null
          display_name_kana: string | null
          role: Database['app']['Enums']['member_role']
          department_id: string | null
          employee_code: string | null
          custom_role_id: string | null
          is_active: boolean
          deleted_at: string | null
          created_at: string
          updated_at: string
          created_by: string | null
          updated_by: string | null
        }
        Insert: {
          organization_id: string
          id?: string
          user_id?: string | null
          invited_email: string
          display_name?: string | null
          display_name_kana?: string | null
          role?: Database['app']['Enums']['member_role']
          department_id?: string | null
          employee_code?: string | null
          custom_role_id?: string | null
          is_active?: boolean
          deleted_at?: string | null
          created_at?: string
          updated_at?: string
          created_by?: string | null
          updated_by?: string | null
        }
        Update: {
          organization_id?: string
          id?: string
          user_id?: string | null
          invited_email?: string
          display_name?: string | null
          display_name_kana?: string | null
          role?: Database['app']['Enums']['member_role']
          department_id?: string | null
          employee_code?: string | null
          custom_role_id?: string | null
          is_active?: boolean
          deleted_at?: string | null
          created_at?: string
          updated_at?: string
          created_by?: string | null
          updated_by?: string | null
        }
        Relationships: []
      }
      organization_roles: {
        Row: {
          organization_id: string
          id: string
          name: string
          capabilities: string[]
          sort_order: number
          is_active: boolean
          created_at: string
          updated_at: string
          created_by: string | null
          updated_by: string | null
        }
        Insert: {
          organization_id: string
          id?: string
          name: string
          capabilities?: string[]
          sort_order?: number
          is_active?: boolean
          created_at?: string
          updated_at?: string
          created_by?: string | null
          updated_by?: string | null
        }
        Update: {
          organization_id?: string
          id?: string
          name?: string
          capabilities?: string[]
          sort_order?: number
          is_active?: boolean
          created_at?: string
          updated_at?: string
          created_by?: string | null
          updated_by?: string | null
        }
        Relationships: []
      }
      organization_settings: {
        Row: {
          organization_id: string
          key: string
          value: Json | null
          created_at: string
          updated_at: string
          updated_by: string | null
        }
        Insert: {
          organization_id: string
          key: string
          value?: Json | null
          created_at?: string
          updated_at?: string
          updated_by?: string | null
        }
        Update: {
          organization_id?: string
          key?: string
          value?: Json | null
          created_at?: string
          updated_at?: string
          updated_by?: string | null
        }
        Relationships: []
      }
      organizations: {
        Row: {
          id: string
          slug: string
          name: string
          legal_name: string | null
          is_active: boolean
          created_at: string
          updated_at: string
        }
        Insert: {
          id?: string
          slug: string
          name: string
          legal_name?: string | null
          is_active?: boolean
          created_at?: string
          updated_at?: string
        }
        Update: {
          id?: string
          slug?: string
          name?: string
          legal_name?: string | null
          is_active?: boolean
          created_at?: string
          updated_at?: string
        }
        Relationships: []
      }
      partners: {
        Row: {
          organization_id: string
          id: string
          name: string
          kana: string | null
          category: string | null
          department: string | null
          contact_name: string | null
          email: string | null
          postal_code: string | null
          address: string | null
          tel: string | null
          invoice_registration_number: string | null
          payment_term_id: string | null
          is_customer: boolean
          is_vendor: boolean
          note: string | null
          deleted_at: string | null
          created_at: string
          updated_at: string
          created_by: string | null
          updated_by: string | null
          honorific: string | null
          cc_emails: string[]
          last_used_at: string | null
        }
        Insert: {
          organization_id: string
          id?: string
          name: string
          kana?: string | null
          category?: string | null
          department?: string | null
          contact_name?: string | null
          email?: string | null
          postal_code?: string | null
          address?: string | null
          tel?: string | null
          invoice_registration_number?: string | null
          payment_term_id?: string | null
          is_customer?: boolean
          is_vendor?: boolean
          note?: string | null
          deleted_at?: string | null
          created_at?: string
          updated_at?: string
          created_by?: string | null
          updated_by?: string | null
          honorific?: string | null
          cc_emails?: string[]
          last_used_at?: string | null
        }
        Update: {
          organization_id?: string
          id?: string
          name?: string
          kana?: string | null
          category?: string | null
          department?: string | null
          contact_name?: string | null
          email?: string | null
          postal_code?: string | null
          address?: string | null
          tel?: string | null
          invoice_registration_number?: string | null
          payment_term_id?: string | null
          is_customer?: boolean
          is_vendor?: boolean
          note?: string | null
          deleted_at?: string | null
          created_at?: string
          updated_at?: string
          created_by?: string | null
          updated_by?: string | null
          honorific?: string | null
          cc_emails?: string[]
          last_used_at?: string | null
        }
        Relationships: []
      }
      payment_terms: {
        Row: {
          organization_id: string
          id: string
          code: string
          label: string
          rule: Json
          sort_order: number
          is_active: boolean
          created_at: string
          updated_at: string
          created_by: string | null
          updated_by: string | null
        }
        Insert: {
          organization_id: string
          id?: string
          code: string
          label: string
          rule: Json
          sort_order?: number
          is_active?: boolean
          created_at?: string
          updated_at?: string
          created_by?: string | null
          updated_by?: string | null
        }
        Update: {
          organization_id?: string
          id?: string
          code?: string
          label?: string
          rule?: Json
          sort_order?: number
          is_active?: boolean
          created_at?: string
          updated_at?: string
          created_by?: string | null
          updated_by?: string | null
        }
        Relationships: []
      }
      payslip_items: {
        Row: {
          organization_id: string
          id: string
          payslip_id: string
          line_no: number
          section: Database['app']['Enums']['payslip_section']
          name: string
          amount: number
          created_at: string
          updated_at: string
          taxable: boolean
          category: string | null
        }
        Insert: {
          organization_id: string
          id?: string
          payslip_id: string
          line_no: number
          section: Database['app']['Enums']['payslip_section']
          name: string
          amount: number
          created_at?: string
          updated_at?: string
          taxable?: boolean
          category?: string | null
        }
        Update: {
          organization_id?: string
          id?: string
          payslip_id?: string
          line_no?: number
          section?: Database['app']['Enums']['payslip_section']
          name?: string
          amount?: number
          created_at?: string
          updated_at?: string
          taxable?: boolean
          category?: string | null
        }
        Relationships: []
      }
      payslips: {
        Row: {
          organization_id: string
          id: string
          member_id: string
          kind: Database['app']['Enums']['payslip_kind']
          year: number
          month: number
          pay_date: string | null
          slip_number: string | null
          sequence_number: number | null
          issue_year: number
          recipient_snapshot: Json
          gross_total: number
          deduction_total: number
          net_total: number
          status: Database['app']['Enums']['payslip_status']
          note: string | null
          recipients: string[]
          pdf_file_id: string | null
          approved_by: string | null
          approved_at: string | null
          sent_at: string | null
          sent_by: string | null
          send_error: string | null
          send_attempts: number
          last_send_attempt_at: string | null
          discarded_at: string | null
          discard_reason: string | null
          created_at: string
          updated_at: string
          created_by: string | null
          updated_by: string | null
          attendance: Json
          taxable_total: number
          consumption_tax_rate: number | null
          consumption_tax: number
          corrects_payslip_id: string | null
          superseded_by: string | null
          superseded_at: string | null
        }
        Insert: {
          organization_id: string
          id?: string
          member_id: string
          kind: Database['app']['Enums']['payslip_kind']
          year: number
          month: number
          pay_date?: string | null
          slip_number?: string | null
          sequence_number?: number | null
          issue_year: number
          recipient_snapshot: Json
          gross_total?: number
          deduction_total?: number
          net_total?: number
          status?: Database['app']['Enums']['payslip_status']
          note?: string | null
          recipients?: string[]
          pdf_file_id?: string | null
          approved_by?: string | null
          approved_at?: string | null
          sent_at?: string | null
          sent_by?: string | null
          send_error?: string | null
          send_attempts?: number
          last_send_attempt_at?: string | null
          discarded_at?: string | null
          discard_reason?: string | null
          created_at?: string
          updated_at?: string
          created_by?: string | null
          updated_by?: string | null
          attendance?: Json
          taxable_total?: number
          consumption_tax_rate?: number | null
          consumption_tax?: number
          corrects_payslip_id?: string | null
          superseded_by?: string | null
          superseded_at?: string | null
        }
        Update: {
          organization_id?: string
          id?: string
          member_id?: string
          kind?: Database['app']['Enums']['payslip_kind']
          year?: number
          month?: number
          pay_date?: string | null
          slip_number?: string | null
          sequence_number?: number | null
          issue_year?: number
          recipient_snapshot?: Json
          gross_total?: number
          deduction_total?: number
          net_total?: number
          status?: Database['app']['Enums']['payslip_status']
          note?: string | null
          recipients?: string[]
          pdf_file_id?: string | null
          approved_by?: string | null
          approved_at?: string | null
          sent_at?: string | null
          sent_by?: string | null
          send_error?: string | null
          send_attempts?: number
          last_send_attempt_at?: string | null
          discarded_at?: string | null
          discard_reason?: string | null
          created_at?: string
          updated_at?: string
          created_by?: string | null
          updated_by?: string | null
          attendance?: Json
          taxable_total?: number
          consumption_tax_rate?: number | null
          consumption_tax?: number
          corrects_payslip_id?: string | null
          superseded_by?: string | null
          superseded_at?: string | null
        }
        Relationships: []
      }
      performance_businesses: {
        Row: {
          organization_id: string
          id: string
          name: string
          level1_label: string
          level2_label: string | null
          level3_label: string
          item_labels: Json
          items_visible: string[]
          productivity_items: string[]
          focus_item: string | null
          case_items: string[]
          sort_order: number
          is_active: boolean
          deleted_at: string | null
          created_at: string
          updated_at: string
          created_by: string | null
          updated_by: string | null
        }
        Insert: {
          organization_id: string
          id?: string
          name: string
          level1_label?: string
          level2_label?: string | null
          level3_label?: string
          item_labels?: Json
          items_visible?: string[]
          productivity_items?: string[]
          focus_item?: string | null
          case_items?: string[]
          sort_order?: number
          is_active?: boolean
          deleted_at?: string | null
          created_at?: string
          updated_at?: string
          created_by?: string | null
          updated_by?: string | null
        }
        Update: {
          organization_id?: string
          id?: string
          name?: string
          level1_label?: string
          level2_label?: string | null
          level3_label?: string
          item_labels?: Json
          items_visible?: string[]
          productivity_items?: string[]
          focus_item?: string | null
          case_items?: string[]
          sort_order?: number
          is_active?: boolean
          deleted_at?: string | null
          created_at?: string
          updated_at?: string
          created_by?: string | null
          updated_by?: string | null
        }
        Relationships: []
      }
      performance_carriers: {
        Row: {
          organization_id: string
          id: string
          code: string
          name: string
          sort_order: number
          is_active: boolean
          uses_mnp: boolean
          uses_new: boolean
          uses_up: boolean
          uses_card: boolean
          uses_denki: boolean
          uses_hikari: boolean
          created_at: string
          updated_at: string
          created_by: string | null
          updated_by: string | null
          deleted_at: string | null
          uses_extra1: boolean
          uses_extra2: boolean
          uses_extra3: boolean
          uses_extra4: boolean
          business_id: string
        }
        Insert: {
          organization_id: string
          id?: string
          code: string
          name: string
          sort_order?: number
          is_active?: boolean
          uses_mnp?: boolean
          uses_new?: boolean
          uses_up?: boolean
          uses_card?: boolean
          uses_denki?: boolean
          uses_hikari?: boolean
          created_at?: string
          updated_at?: string
          created_by?: string | null
          updated_by?: string | null
          deleted_at?: string | null
          uses_extra1?: boolean
          uses_extra2?: boolean
          uses_extra3?: boolean
          uses_extra4?: boolean
          business_id: string
        }
        Update: {
          organization_id?: string
          id?: string
          code?: string
          name?: string
          sort_order?: number
          is_active?: boolean
          uses_mnp?: boolean
          uses_new?: boolean
          uses_up?: boolean
          uses_card?: boolean
          uses_denki?: boolean
          uses_hikari?: boolean
          created_at?: string
          updated_at?: string
          created_by?: string | null
          updated_by?: string | null
          deleted_at?: string | null
          uses_extra1?: boolean
          uses_extra2?: boolean
          uses_extra3?: boolean
          uses_extra4?: boolean
          business_id?: string
        }
        Relationships: []
      }
      performance_days: {
        Row: {
          organization_id: string
          id: string
          member_id: string
          work_date: string
          worked: boolean
          note: string | null
          deleted_at: string | null
          created_at: string
          updated_at: string
          created_by: string | null
          updated_by: string | null
        }
        Insert: {
          organization_id: string
          id?: string
          member_id: string
          work_date: string
          worked: boolean
          note?: string | null
          deleted_at?: string | null
          created_at?: string
          updated_at?: string
          created_by?: string | null
          updated_by?: string | null
        }
        Update: {
          organization_id?: string
          id?: string
          member_id?: string
          work_date?: string
          worked?: boolean
          note?: string | null
          deleted_at?: string | null
          created_at?: string
          updated_at?: string
          created_by?: string | null
          updated_by?: string | null
        }
        Relationships: []
      }
      performance_entries: {
        Row: {
          organization_id: string
          id: string
          performance_day_id: string
          carrier_id: string
          site_id: string
          client_id: string | null
          mnp_count: number
          new_count: number
          up_count: number
          card_count: number
          denki_count: number
          hikari_count: number
          created_at: string
          updated_at: string
          created_by: string | null
          updated_by: string | null
          extra1_count: number
          extra2_count: number
          extra3_count: number
          extra4_count: number
        }
        Insert: {
          organization_id: string
          id?: string
          performance_day_id: string
          carrier_id: string
          site_id: string
          client_id?: string | null
          mnp_count?: number
          new_count?: number
          up_count?: number
          card_count?: number
          denki_count?: number
          hikari_count?: number
          created_at?: string
          updated_at?: string
          created_by?: string | null
          updated_by?: string | null
          extra1_count?: number
          extra2_count?: number
          extra3_count?: number
          extra4_count?: number
        }
        Update: {
          organization_id?: string
          id?: string
          performance_day_id?: string
          carrier_id?: string
          site_id?: string
          client_id?: string | null
          mnp_count?: number
          new_count?: number
          up_count?: number
          card_count?: number
          denki_count?: number
          hikari_count?: number
          created_at?: string
          updated_at?: string
          created_by?: string | null
          updated_by?: string | null
          extra1_count?: number
          extra2_count?: number
          extra3_count?: number
          extra4_count?: number
        }
        Relationships: []
      }
      performance_leave_requests: {
        Row: {
          organization_id: string
          id: string
          member_id: string
          leave_date: string
          batch_id: string
          reason: string | null
          status: string
          decided_by: string | null
          decided_at: string | null
          decision_note: string | null
          created_at: string
          updated_at: string
          created_by: string | null
          updated_by: string | null
          sheet_status: string | null
          sheet_note: string | null
          sheet_checked_at: string | null
        }
        Insert: {
          organization_id: string
          id?: string
          member_id: string
          leave_date: string
          batch_id: string
          reason?: string | null
          status?: string
          decided_by?: string | null
          decided_at?: string | null
          decision_note?: string | null
          created_at?: string
          updated_at?: string
          created_by?: string | null
          updated_by?: string | null
          sheet_status?: string | null
          sheet_note?: string | null
          sheet_checked_at?: string | null
        }
        Update: {
          organization_id?: string
          id?: string
          member_id?: string
          leave_date?: string
          batch_id?: string
          reason?: string | null
          status?: string
          decided_by?: string | null
          decided_at?: string | null
          decision_note?: string | null
          created_at?: string
          updated_at?: string
          created_by?: string | null
          updated_by?: string | null
          sheet_status?: string | null
          sheet_note?: string | null
          sheet_checked_at?: string | null
        }
        Relationships: []
      }
      performance_sites: {
        Row: {
          organization_id: string
          id: string
          carrier_id: string
          name: string
          is_active: boolean
          deleted_at: string | null
          created_at: string
          updated_at: string
          created_by: string | null
          updated_by: string | null
          week_start: string | null
        }
        Insert: {
          organization_id: string
          id?: string
          carrier_id: string
          name: string
          is_active?: boolean
          deleted_at?: string | null
          created_at?: string
          updated_at?: string
          created_by?: string | null
          updated_by?: string | null
          week_start?: string | null
        }
        Update: {
          organization_id?: string
          id?: string
          carrier_id?: string
          name?: string
          is_active?: boolean
          deleted_at?: string | null
          created_at?: string
          updated_at?: string
          created_by?: string | null
          updated_by?: string | null
          week_start?: string | null
        }
        Relationships: []
      }
      performance_site_weeks: {
        Row: {
          organization_id: string
          id: string
          site_id: string
          week_of: string
          start_date: string
          created_at: string
          updated_at: string
          created_by: string | null
          updated_by: string | null
        }
        Insert: {
          organization_id: string
          id?: string
          site_id: string
          week_of: string
          start_date: string
          created_at?: string
          updated_at?: string
          created_by?: string | null
          updated_by?: string | null
        }
        Update: {
          organization_id?: string
          id?: string
          site_id?: string
          week_of?: string
          start_date?: string
          created_at?: string
          updated_at?: string
          created_by?: string | null
          updated_by?: string | null
        }
        Relationships: []
      }
      performance_submission_exceptions: {
        Row: {
          organization_id: string
          id: string
          member_id: string
          work_date: string
          is_required: boolean
          note: string | null
          created_at: string
          updated_at: string
          created_by: string | null
          updated_by: string | null
          deleted_at: string | null
        }
        Insert: {
          organization_id: string
          id?: string
          member_id: string
          work_date: string
          is_required: boolean
          note?: string | null
          created_at?: string
          updated_at?: string
          created_by?: string | null
          updated_by?: string | null
          deleted_at?: string | null
        }
        Update: {
          organization_id?: string
          id?: string
          member_id?: string
          work_date?: string
          is_required?: boolean
          note?: string | null
          created_at?: string
          updated_at?: string
          created_by?: string | null
          updated_by?: string | null
          deleted_at?: string | null
        }
        Relationships: []
      }
      performance_submission_settings: {
        Row: {
          organization_id: string
          id: string
          member_id: string
          is_required: boolean
          weekdays: string[]
          note: string | null
          created_at: string
          updated_at: string
          created_by: string | null
          updated_by: string | null
          uses_schedule: boolean
        }
        Insert: {
          organization_id: string
          id?: string
          member_id: string
          is_required?: boolean
          weekdays?: string[]
          note?: string | null
          created_at?: string
          updated_at?: string
          created_by?: string | null
          updated_by?: string | null
          uses_schedule?: boolean
        }
        Update: {
          organization_id?: string
          id?: string
          member_id?: string
          is_required?: boolean
          weekdays?: string[]
          note?: string | null
          created_at?: string
          updated_at?: string
          created_by?: string | null
          updated_by?: string | null
          uses_schedule?: boolean
        }
        Relationships: []
      }
      receipts: {
        Row: {
          organization_id: string
          id: string
          expense_id: string
          file_id: string
          thumbnail_file_id: string | null
          sort_order: number
          created_at: string
          created_by: string | null
        }
        Insert: {
          organization_id: string
          id?: string
          expense_id: string
          file_id: string
          thumbnail_file_id?: string | null
          sort_order?: number
          created_at?: string
          created_by?: string | null
        }
        Update: {
          organization_id?: string
          id?: string
          expense_id?: string
          file_id?: string
          thumbnail_file_id?: string | null
          sort_order?: number
          created_at?: string
          created_by?: string | null
        }
        Relationships: []
      }
      received_invoices: {
        Row: {
          organization_id: string
          id: string
          partner_id: string | null
          issuer_name_raw: string | null
          invoice_number_raw: string | null
          amount: number | null
          issue_date: string | null
          due_date: string | null
          file_id: string | null
          status: Database['app']['Enums']['received_invoice_status']
          paid_on: string | null
          payment_method: string | null
          received_at: string
          source: string
          raw_email: Json | null
          confirmed_by: string | null
          confirmed_at: string | null
          note: string | null
          created_at: string
          created_by: string | null
          updated_at: string
          updated_by: string | null
          sender_email: string | null
          subject: string | null
          ai_confidence: number | null
          inbound_email_id: string | null
          inbound_attachment_key: string | null
          dismissed_at: string | null
          dismissed_by: string | null
          dismiss_reason: string | null
        }
        Insert: {
          organization_id: string
          id?: string
          partner_id?: string | null
          issuer_name_raw?: string | null
          invoice_number_raw?: string | null
          amount?: number | null
          issue_date?: string | null
          due_date?: string | null
          file_id?: string | null
          status?: Database['app']['Enums']['received_invoice_status']
          paid_on?: string | null
          payment_method?: string | null
          received_at?: string
          source?: string
          raw_email?: Json | null
          confirmed_by?: string | null
          confirmed_at?: string | null
          note?: string | null
          created_at?: string
          created_by?: string | null
          updated_at?: string
          updated_by?: string | null
          sender_email?: string | null
          subject?: string | null
          ai_confidence?: number | null
          inbound_email_id?: string | null
          inbound_attachment_key?: string | null
          dismissed_at?: string | null
          dismissed_by?: string | null
          dismiss_reason?: string | null
        }
        Update: {
          organization_id?: string
          id?: string
          partner_id?: string | null
          issuer_name_raw?: string | null
          invoice_number_raw?: string | null
          amount?: number | null
          issue_date?: string | null
          due_date?: string | null
          file_id?: string | null
          status?: Database['app']['Enums']['received_invoice_status']
          paid_on?: string | null
          payment_method?: string | null
          received_at?: string
          source?: string
          raw_email?: Json | null
          confirmed_by?: string | null
          confirmed_at?: string | null
          note?: string | null
          created_at?: string
          created_by?: string | null
          updated_at?: string
          updated_by?: string | null
          sender_email?: string | null
          subject?: string | null
          ai_confidence?: number | null
          inbound_email_id?: string | null
          inbound_attachment_key?: string | null
          dismissed_at?: string | null
          dismissed_by?: string | null
          dismiss_reason?: string | null
        }
        Relationships: []
      }
      settlement_items: {
        Row: {
          organization_id: string
          id: string
          settlement_id: string
          expense_id: string
          amount: number
          created_at: string
        }
        Insert: {
          organization_id: string
          id?: string
          settlement_id: string
          expense_id: string
          amount: number
          created_at?: string
        }
        Update: {
          organization_id?: string
          id?: string
          settlement_id?: string
          expense_id?: string
          amount?: number
          created_at?: string
        }
        Relationships: []
      }
      settlements: {
        Row: {
          organization_id: string
          id: string
          member_id: string
          amount: number
          settled_at: string
          settled_by: string
          method: string | null
          note: string | null
          reversal_of_settlement_id: string | null
          created_at: string
        }
        Insert: {
          organization_id: string
          id?: string
          member_id: string
          amount: number
          settled_at?: string
          settled_by: string
          method?: string | null
          note?: string | null
          reversal_of_settlement_id?: string | null
          created_at?: string
        }
        Update: {
          organization_id?: string
          id?: string
          member_id?: string
          amount?: number
          settled_at?: string
          settled_by?: string
          method?: string | null
          note?: string | null
          reversal_of_settlement_id?: string | null
          created_at?: string
        }
        Relationships: []
      }
      users: {
        Row: {
          id: string
          email: string
          display_name: string | null
          avatar_url: string | null
          created_at: string
          updated_at: string
        }
        Insert: {
          id: string
          email: string
          display_name?: string | null
          avatar_url?: string | null
          created_at?: string
          updated_at?: string
        }
        Update: {
          id?: string
          email?: string
          display_name?: string | null
          avatar_url?: string | null
          created_at?: string
          updated_at?: string
        }
        Relationships: []
      }
      withholding_slip_deliveries: {
        Row: {
          organization_id: string
          id: string
          member_id: string
          year: number
          file_id: string
          adjusted: boolean
          published_at: string
          superseded_at: string | null
          created_at: string
          updated_at: string
          created_by: string | null
          updated_by: string | null
        }
        Insert: {
          organization_id: string
          id?: string
          member_id: string
          year: number
          file_id: string
          adjusted?: boolean
          published_at?: string
          superseded_at?: string | null
          created_at?: string
          updated_at?: string
          created_by?: string | null
          updated_by?: string | null
        }
        Update: {
          organization_id?: string
          id?: string
          member_id?: string
          year?: number
          file_id?: string
          adjusted?: boolean
          published_at?: string
          superseded_at?: string | null
          created_at?: string
          updated_at?: string
          created_by?: string | null
          updated_by?: string | null
        }
        Relationships: []
      }
      workflow_steps: {
        Row: {
          organization_id: string
          id: string
          workflow_id: string
          step_no: number
          name: string
          required_role: Database['app']['Enums']['member_role']
          created_at: string
        }
        Insert: {
          organization_id: string
          id?: string
          workflow_id: string
          step_no: number
          name: string
          required_role?: Database['app']['Enums']['member_role']
          created_at?: string
        }
        Update: {
          organization_id?: string
          id?: string
          workflow_id?: string
          step_no?: number
          name?: string
          required_role?: Database['app']['Enums']['member_role']
          created_at?: string
        }
        Relationships: []
      }
      workflows: {
        Row: {
          organization_id: string
          id: string
          target_type: string
          name: string
          is_active: boolean
          created_at: string
          updated_at: string
        }
        Insert: {
          organization_id: string
          id?: string
          target_type: string
          name: string
          is_active?: boolean
          created_at?: string
          updated_at?: string
        }
        Update: {
          organization_id?: string
          id?: string
          target_type?: string
          name?: string
          is_active?: boolean
          created_at?: string
          updated_at?: string
        }
        Relationships: []
      }
      year_end_adjustments: {
        Row: {
          organization_id: string
          id: string
          member_id: string
          year: number
          declaration: Json
          result: Json | null
          status: string
          finalized_at: string | null
          finalized_by: string | null
          created_at: string
          updated_at: string
          created_by: string | null
          updated_by: string | null
        }
        Insert: {
          organization_id: string
          id?: string
          member_id: string
          year: number
          declaration?: Json
          result?: Json | null
          status?: string
          finalized_at?: string | null
          finalized_by?: string | null
          created_at?: string
          updated_at?: string
          created_by?: string | null
          updated_by?: string | null
        }
        Update: {
          organization_id?: string
          id?: string
          member_id?: string
          year?: number
          declaration?: Json
          result?: Json | null
          status?: string
          finalized_at?: string | null
          finalized_by?: string | null
          created_at?: string
          updated_at?: string
          created_by?: string | null
          updated_by?: string | null
        }
        Relationships: []
      }
      year_end_submissions: {
        Row: {
          organization_id: string
          id: string
          member_id: string
          year: number
          declaration: Json
          status: string
          submitted_at: string | null
          accepted_at: string | null
          accepted_by: string | null
          electronic_consent_at: string | null
          created_at: string
          updated_at: string
          created_by: string | null
          updated_by: string | null
        }
        Insert: {
          organization_id: string
          id?: string
          member_id: string
          year: number
          declaration?: Json
          status?: string
          submitted_at?: string | null
          accepted_at?: string | null
          accepted_by?: string | null
          electronic_consent_at?: string | null
          created_at?: string
          updated_at?: string
          created_by?: string | null
          updated_by?: string | null
        }
        Update: {
          organization_id?: string
          id?: string
          member_id?: string
          year?: number
          declaration?: Json
          status?: string
          submitted_at?: string | null
          accepted_at?: string | null
          accepted_by?: string | null
          electronic_consent_at?: string | null
          created_at?: string
          updated_at?: string
          created_by?: string | null
          updated_by?: string | null
        }
        Relationships: []
      }
    }
    Views: {
      v_ebook_documents: {
        Row: {
          doc_type: string | null
          doc_id: string | null
          organization_id: string | null
          transaction_date: string | null
          amount: number | null
          partner_id: string | null
          partner_name: string | null
          document_number: string | null
          file_id: string | null
          created_at: string | null
        }
        Relationships: []
      }
      v_expense_dashboard: {
        Row: {
          organization_id: string | null
          personal_advance_this_month: number | null
          unsettled_total: number | null
          awaiting_approval_total: number | null
          awaiting_payment_total: number | null
          settled_total: number | null
          review_tax_rate_count: number | null
          review_no_receipt_count: number | null
        }
        Relationships: []
      }
      v_expense_settlement_status: {
        Row: {
          organization_id: string | null
          expense_id: string | null
          payer_member_id: string | null
          amount: number | null
          status: Database['app']['Enums']['expense_status'] | null
          payment_method: Database['app']['Enums']['payment_method'] | null
          used_on: string | null
          category_id: string | null
          settlement_id: string | null
          is_transport: boolean | null
          is_settleable: boolean | null
          is_awaiting_approval: boolean | null
          is_unsettled: boolean | null
          needs_review_tax_rate: boolean | null
          needs_review_receipt: boolean | null
          needs_review_category: boolean | null
        }
        Relationships: []
      }
      v_invoice_receivable_dashboard: {
        Row: {
          organization_id: string | null
          outstanding_total: number | null
          outstanding_count: number | null
          overdue_total: number | null
          overdue_count: number | null
          billed_total: number | null
          paid_total: number | null
          oldest_due_date: string | null
        }
        Relationships: []
      }
      v_invoice_receivables: {
        Row: {
          organization_id: string | null
          invoice_id: string | null
          invoice_number: string | null
          partner_id: string | null
          partner_name: string | null
          subject: string | null
          issue_date: string | null
          due_date: string | null
          sent_at: string | null
          total: number | null
          paid_total: number | null
          outstanding: number | null
          last_paid_on: string | null
          payment_count: number | null
        }
        Relationships: []
      }
      v_performance_monthly_breakdown: {
        Row: {
          organization_id: string | null
          year: number | null
          month: number | null
          carrier_id: string | null
          site_id: string | null
          client_id: string | null
          mnp_total: number | null
          new_total: number | null
          up_total: number | null
          card_total: number | null
          denki_total: number | null
          hikari_total: number | null
          extra1_total: number | null
          extra2_total: number | null
          extra3_total: number | null
          extra4_total: number | null
          entry_count: number | null
          member_days: number | null
        }
        Relationships: []
      }
      v_performance_monthly_by_member: {
        Row: {
          organization_id: string | null
          member_id: string | null
          year: number | null
          month: number | null
          worked_days: number | null
          submitted_days: number | null
          mnp_total: number | null
          new_total: number | null
          up_total: number | null
          card_total: number | null
          denki_total: number | null
          hikari_total: number | null
          extra1_total: number | null
          extra2_total: number | null
          extra3_total: number | null
          extra4_total: number | null
          entry_count: number | null
        }
        Relationships: []
      }
      v_performance_monthly_by_member_business: {
        Row: {
          organization_id: string | null
          member_id: string | null
          business_id: string | null
          year: number | null
          month: number | null
          worked_days: number | null
          mnp_total: number | null
          new_total: number | null
          up_total: number | null
          card_total: number | null
          denki_total: number | null
          hikari_total: number | null
          extra1_total: number | null
          extra2_total: number | null
          extra3_total: number | null
          extra4_total: number | null
          entry_count: number | null
        }
        Relationships: []
      }
      v_unsettled_by_member: {
        Row: {
          organization_id: string | null
          member_id: string | null
          expense_count: number | null
          unsettled_amount: number | null
          oldest_used_on: string | null
        }
        Relationships: []
      }
    }
    Functions: {
      assign_invoice_number: {
        Args: {
          target_invoice_id?: string | null
        }
        Returns: Json
      }
      assign_payslip_number: {
        Args: {
          target_payslip_id?: string | null
        }
        Returns: Json
      }
      begin_invoice_send: {
        Args: {
          target_invoice_id?: string | null
          send_mode?: string | null
          target_scheduled_at?: string | null
          target_recipients?: unknown | null
          target_pdf_file_id?: string | null
          target_cc?: unknown | null
        }
        Returns: Json
      }
      begin_payslip_send: {
        Args: {
          target_payslip_id?: string | null
          target_recipients?: unknown | null
          target_pdf_file_id?: string | null
        }
        Returns: Json
      }
      claim_due_invoices: {
        Args: {
          max_count?: number | null
          invoice_id?: string | null
          organization_id?: string | null
        }
        Returns: Json
      }
      decide_expense: {
        Args: {
          target_expense_id?: string | null
          decision?: Database['app']['Enums']['approval_action'] | null
          decision_comment?: string | null
        }
        Returns: Json
      }
      delete_bank_account: {
        Args: {
          target_id?: string | null
        }
        Returns: Json
      }
      save_company_policy: {
        Args: {
          target_organization_id: string
          target_policy_id: string | null
          target_title: string
          target_description: string
          target_visibility: string
          target_viewer_ids: string[]
          target_storage_path: string | null
          target_file_name: string | null
          target_file_size: number | null
        }
        Returns: Json
      }
      delete_company_policy: {
        Args: { target_policy_id: string }
        Returns: Json
      }
      delete_performance_day: {
        Args: {
          target_day_id?: string | null
        }
        Returns: Json
      }
      delete_performance_master: {
        Args: {
          target_kind?: string | null
          target_id?: string | null
        }
        Returns: Json
      }
      discard_invoice: {
        Args: {
          target_invoice_id?: string | null
          reason?: string | null
        }
        Returns: Json
      }
      discard_payslip: {
        Args: {
          target_payslip_id?: string | null
          reason?: string | null
        }
        Returns: Json
      }
      execute_settlement: {
        Args: {
          target_member_id?: string | null
          expense_ids?: unknown | null
          settlement_method?: string | null
          settlement_note?: string | null
        }
        Returns: Json
      }
      finish_invoice_send: {
        Args: {
          target_invoice_id?: string | null
          succeeded?: boolean | null
          failure_message?: string | null
        }
        Returns: Json
      }
      finish_payslip_send: {
        Args: {
          target_payslip_id?: string | null
          succeeded?: boolean | null
          failure_message?: string | null
        }
        Returns: Json
      }
      issue_line_link_code: {
        Args: {
          target_organization_id?: string | null
        }
        Returns: Json
      }
      link_line_account: {
        Args: {
          target_code?: string | null
          target_line_user_id?: string | null
          target_display_name?: string | null
        }
        Returns: Json
      }
      mark_line_blocked: {
        Args: {
          target_line_user_id?: string | null
        }
        Returns: Json
      }
      list_performance_clients: {
        Args: { target_organization_id: string }
        Returns: {
          id: string
          name: string
        }[]
      }
      performance_range_totals: {
        Args: {
          target_org?: string | null
          range_from?: string | null
          range_to?: string | null
          target_member?: string | null
          target_business?: string | null
          worked_days?: number | null
          submitted_days?: number | null
          mnp_total?: number | null
          new_total?: number | null
          up_total?: number | null
          card_total?: number | null
          denki_total?: number | null
          hikari_total?: number | null
          extra1_total?: number | null
          extra2_total?: number | null
          extra3_total?: number | null
          extra4_total?: number | null
          entry_count?: number | null
        }
        Returns: Json
      }
      record_invoice_payment: {
        Args: {
          target_invoice?: string | null
          target_paid_on?: string | null
          target_amount?: number | null
          target_method?: string | null
          target_note?: string | null
        }
        Returns: Json
      }
      record_line_message: {
        Args: {
          target_organization_id?: string | null
          target_line_account_id?: string | null
          target_event_type?: string | null
          target_body?: string | null
          target_status?: string | null
          target_reason?: string | null
        }
        Returns: Json
      }
      recover_stuck_invoice: {
        Args: {
          target_invoice_id?: string | null
        }
        Returns: Json
      }
      register_partner_for_invoice: {
        Args: {
          target_organization_id?: string | null
          partner_name?: string | null
          partner_department?: string | null
          partner_contact_name?: string | null
          partner_honorific?: string | null
          partner_category?: string | null
          partner_email?: string | null
          partner_cc?: unknown | null
          partner_payment_term_id?: string | null
        }
        Returns: Json
      }
      reverse_settlement: {
        Args: {
          target_settlement_id?: string | null
          reversal_note?: string | null
        }
        Returns: Json
      }
      save_invoice: {
        Args: {
          target_invoice_id?: string | null
          target_partner_id?: string | null
          target_issue_date?: string | null
          target_due_date?: string | null
          target_subject?: string | null
          target_note?: string | null
          target_items?: Json | null
          target_send_mode?: string | null
          target_send_at?: string | null
          target_bank_account_id?: string | null
        }
        Returns: Json
      }
      save_payslip: {
        Args: {
          target_payslip_id?: string | null
          target_member_id?: string | null
          target_kind?: string | null
          target_year?: number | null
          target_month?: number | null
          target_pay_date?: string | null
          target_note?: string | null
          target_items?: Json | null
          target_attendance?: Json | null
          target_tax_rate?: number | null
        }
        Returns: Json
      }
      save_performance_day: {
        Args: {
          target_day_id?: string | null
          target_member_id?: string | null
          target_work_date?: string | null
          target_worked?: boolean | null
          target_note?: string | null
          target_entries?: Json | null
        }
        Returns: Json
      }
      save_transport_expenses: {
        Args: {
          target_member_id?: string | null
          target_rows?: Json | null
          target_submit?: boolean | null
        }
        Returns: Json
      }
      set_default_bank_account: {
        Args: {
          target_id?: string | null
        }
        Returns: Json
      }
      set_submission_exception: {
        Args: {
          target_member_id?: string | null
          target_work_date?: string | null
          target_is_required?: boolean | null
          target_note?: string | null
          target_clear?: boolean | null
        }
        Returns: Json
      }
      import_shift_schedules: {
        Args: {
          target_organization_id?: string | null
          target_year?: number | null
          target_month?: number | null
          entries?: Json | null
        }
        Returns: Json
      }
      save_shift_import_preset: {
        Args: {
          target_organization_id?: string | null
          preset?: Json | null
        }
        Returns: Json
      }
      save_shift_sheet_source: {
        Args: {
          target_organization_id?: string | null
          source?: Json | null
        }
        Returns: Json
      }
      record_leave_sheet_result: {
        Args: { target_request_id: string; target_status: string; target_note: string }
        Returns: Json
      }
      submit_leave_request: {
        Args: { target_organization_id: string; target_dates: string[]; target_reason: string }
        Returns: Json
      }
      decide_leave_request: {
        Args: { target_request_id: string; target_approve: boolean; target_note: string }
        Returns: Json
      }
      set_submission_schedule: {
        Args: {
          target_member_id?: string | null
          target_year?: number | null
          target_month?: number | null
          target_dates?: unknown | null
          target_note?: string | null
        }
        Returns: Json
      }
      set_submission_setting: {
        Args: {
          target_member_id?: string | null
          target_is_required?: boolean | null
          target_weekdays?: unknown | null
          target_note?: string | null
          target_uses_schedule?: boolean | null
        }
        Returns: Json
      }
      start_payslip_correction: {
        Args: {
          target_payslip_id?: string | null
        }
        Returns: Json
      }
      unlink_line_account: {
        Args: {
          target_member_id?: string | null
        }
        Returns: Json
      }
      void_invoice_payment: {
        Args: {
          target_payment?: string | null
          target_reason?: string | null
        }
        Returns: Json
      }
    }
    Enums: Record<string, never>
    CompositeTypes: Record<string, never>
  }
  app: {
    Tables: Record<string, never>
    Views: Record<string, never>
    Functions: Record<string, never>
    Enums: {
      approval_action: 'approved' | 'returned' | 'rejected'
      email_status: 'queued' | 'sent' | 'failed'
      expense_status: 'draft' | 'submitted' | 'approved' | 'awaiting_settlement' | 'settled' | 'returned' | 'rejected'
      invoice_status: 'draft' | 'pending_approval' | 'approved' | 'scheduled' | 'sending' | 'sent' | 'discarded'
      line_account_status: 'pending' | 'linked' | 'unlinked' | 'blocked'
      line_message_status: 'sent' | 'failed' | 'skipped'
      member_role: 'viewer' | 'member' | 'admin' | 'owner'
      payment_method: 'personal_advance' | 'corporate_card' | 'petty_cash'
      payslip_kind: 'salary' | 'contract' | 'bonus'
      payslip_section: 'earning' | 'deduction'
      payslip_status: 'draft' | 'pending_approval' | 'approved' | 'sending' | 'sent' | 'discarded'
      received_invoice_status: 'unconfirmed' | 'confirmed' | 'paid'
      storage_provider: 'supabase' | 'google_drive'
      tax_rate_type: 'rate_10' | 'rate_8' | 'exempt' | 'unknown'
    }
    CompositeTypes: Record<string, never>
  }
}
