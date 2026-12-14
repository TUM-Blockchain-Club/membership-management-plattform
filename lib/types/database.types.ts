import type {
  RecruitingApplicationRow,
  RecruitingBookingUrlResult,
  RecruitingCycleResult,
  RecruitingCycleRow,
  RecruitingEmailTemplateRow,
  RecruitingEventRow,
  RecruitingFormPublishResult,
  RecruitingFormVersionRow,
  RecruitingGmailSyncRow,
  RecruitingManualApplicationResult,
  RecruitingMarkFailedResult,
  RecruitingMarkSentResult,
  RecruitingMessageRow,
  RecruitingNoteResult,
  RecruitingNoteRow,
  RecruitingPotentialMarkRow,
  RecruitingPublicCycle,
  RecruitingReviewResult,
  RecruitingReviewRow,
  RecruitingSavedViewRow,
  RecruitingSubmitResult,
  RecruitingTemplateUpdateResult,
  RecruitingTogglePotentialResult,
  RecruitingTransitionResult,
  RecruitingWithdrawPreviewResult,
  RecruitingWithdrawResult,
} from '@/lib/recruiting/types'

export type MemberRole = 'Core Member' | 'Ex-Core Member' | 'Board Member' | 'Guest';

export type MemberStatus = 'Active' | 'Honorary' | 'Alumni' | 'Advisor' | 'Passive' | 'Kicked out' | 'Left';

export type Department =
  | 'President'
  | 'Vice President'
  | 'Industry'
  | 'Web3 Talents'
  | 'Legal & Finance'
  | 'External Relations'
  | 'Research'
  | 'Marketing'
  | 'IT & Development'
  | 'IT&Dev';

export type MerchSize = 'XS' | 'S' | 'M' | 'L' | 'XL' | 'XXL';

export type MemberPicture =
  | string
  | {
      data?: number[]
    }
  | null

export type Json = string | number | boolean | null | { [key: string]: Json | undefined } | Json[]

export interface Member {
  id: number;
  created_at: string;
  Name: string | null;
  Role: MemberRole | string | null;
  Status: MemberStatus | string | null;
  Department: string | null;
  'Project/Task': string | null;
  'Area of Expertise': string | null;
  Picture: MemberPicture;
  Uni: string | null;
  'Semester Joined': string | null;
  Degree: string | null;
  Phone: string | null;
  'Private Email': string | null;
  'TBC Email': string | null;
  'University Email': string | null;
  Linkedin: string | null;
  Telegram: string | null;
  Discord: string | null;
  Instagram: string | null;
  Twitter: string | null;
  'Size Merch': MerchSize | string | null;
  Batch?: string | number | null;
  'Bachelor/Master'?: string | null;
  UUID?: string | null;
  degree_at_uni?: string | null;
  highlight?: string | null;
  nft_avatar?: string | null;
  nft_consent?: boolean | null;
  nickname?: string | null;
  cc_interests?: string[] | null;
  cc_study_programme?: string | null;
  cc_already_know?: number[] | null;
  cc_favourite_coffee?: string | null;
  cc_favourite_spots?: string[] | null;
  cc_fun_fact?: string | null;
  cc_active?: boolean | null;
  /** Interview booking link used in recruiting emails (supabase/recruiting.sql). */
  booking_url?: string | null;
}

export interface CoffeeChatRound {
  id: string
  month: string
  status: 'open' | 'paired' | 'closed'
  signup_deadline: string | null
  meet_deadline: string | null
  created_at: string
}

export interface CoffeeChatAdmin {
  member_id: number
  assigned_by: number | null
  created_at: string
}

export interface NftAdmin {
  member_id: number
  assigned_by: number | null
  created_at: string
}

export interface CoffeeChatSignup {
  id: string
  round_id: string
  member_id: number
  signed_up_at: string
}

export interface CoffeeChatPair {
  id: string
  round_id: string
  person1_id: number
  person2_id: number
  person3_id: number | null
  icebreaker_q1?: string | null
  icebreaker_q2?: string | null
  icebreaker_q3?: string | null
  status: 'pending' | 'met' | 'skipped'
  selfie_path: string | null
  date_met: string | null
  person1_signed_off: boolean
  person2_signed_off: boolean
  person3_signed_off: boolean
  rating?: number | null
  highlight_note: string | null
  created_at: string
}

export interface NewsletterProject {
  id: string
  name: string
  subject: string | null
  from_name: string | null
  from_email: string | null
  to_address: string | null
  html: string | null
  gjs_data: Record<string, unknown> | null
  created_by: string | null
  created_at: string
  updated_at: string
}

export interface NewsletterDelivery {
  id: string
  project_id: string | null
  delivery_type: 'test' | 'campaign'
  status: 'sent' | 'delivered' | 'failed'
  subject: string
  from_name: string | null
  from_email: string
  recipient: string
  mailgun_message_id: string | null
  mailgun_message: string | null
  last_event: string | null
  last_event_at: string | null
  event_summary: Record<string, number>
  created_by: string | null
  created_at: string
  updated_at: string
}

export interface NewsletterDeliveryEvent {
  id: string
  delivery_id: string
  event: string
  recipient: string
  event_timestamp: string
  raw_payload: Record<string, unknown>
  created_at: string
}

export interface Database {
  public: {
    Tables: {
      members_main: {
        Row: Member & Record<string, unknown>
        Insert: Omit<Member, 'id' | 'created_at'>
        Update: Partial<Omit<Member, 'id' | 'created_at'>>
        Relationships: []
      }
      cc_admins: {
        Row: CoffeeChatAdmin & Record<string, unknown>
        Insert: CoffeeChatAdmin
        Update: Partial<CoffeeChatAdmin>
        Relationships: [
          {
            foreignKeyName: 'cc_admins_member_id_fkey'
            columns: ['member_id']
            isOneToOne: true
            referencedRelation: 'members_main'
            referencedColumns: ['id']
          },
          {
            foreignKeyName: 'cc_admins_assigned_by_fkey'
            columns: ['assigned_by']
            isOneToOne: false
            referencedRelation: 'members_main'
            referencedColumns: ['id']
          },
        ]
      }
      nft_admins: {
        Row: NftAdmin & Record<string, unknown>
        Insert: NftAdmin
        Update: Partial<NftAdmin>
        Relationships: [
          {
            foreignKeyName: 'nft_admins_member_id_fkey'
            columns: ['member_id']
            isOneToOne: true
            referencedRelation: 'members_main'
            referencedColumns: ['id']
          },
          {
            foreignKeyName: 'nft_admins_assigned_by_fkey'
            columns: ['assigned_by']
            isOneToOne: false
            referencedRelation: 'members_main'
            referencedColumns: ['id']
          },
        ]
      }
      cc_rounds: {
        Row: CoffeeChatRound & Record<string, unknown>
        Insert: Pick<CoffeeChatRound, 'month'> &
          Partial<Omit<CoffeeChatRound, 'month'>>
        Update: Partial<Omit<CoffeeChatRound, 'id' | 'created_at'>>
        Relationships: []
      }
      cc_signups: {
        Row: CoffeeChatSignup & Record<string, unknown>
        Insert: Pick<CoffeeChatSignup, 'round_id' | 'member_id'> &
          Partial<Omit<CoffeeChatSignup, 'round_id' | 'member_id'>>
        Update: Partial<Omit<CoffeeChatSignup, 'id' | 'signed_up_at'>>
        Relationships: [
          {
            foreignKeyName: 'cc_signups_round_id_fkey'
            columns: ['round_id']
            isOneToOne: false
            referencedRelation: 'cc_rounds'
            referencedColumns: ['id']
          },
          {
            foreignKeyName: 'cc_signups_member_id_fkey'
            columns: ['member_id']
            isOneToOne: false
            referencedRelation: 'members_main'
            referencedColumns: ['id']
          },
        ]
      }
      cc_pairs: {
        Row: CoffeeChatPair & Record<string, unknown>
        Insert: Pick<CoffeeChatPair, 'round_id' | 'person1_id' | 'person2_id'> &
          Partial<Omit<CoffeeChatPair, 'round_id' | 'person1_id' | 'person2_id'>>
        Update: Partial<Omit<CoffeeChatPair, 'id' | 'round_id' | 'created_at'>>
        Relationships: [
          {
            foreignKeyName: 'cc_pairs_round_id_fkey'
            columns: ['round_id']
            isOneToOne: false
            referencedRelation: 'cc_rounds'
            referencedColumns: ['id']
          },
        ]
      }
      newsletter_projects: {
        Row: NewsletterProject & Record<string, unknown>
        Insert: Partial<Pick<NewsletterProject, 'id' | 'created_at' | 'updated_at'>> &
          Pick<NewsletterProject, 'name'> &
          Partial<Omit<NewsletterProject, 'id' | 'name' | 'created_at' | 'updated_at'>>
        Update: Partial<Omit<NewsletterProject, 'id' | 'created_at' | 'updated_at'>>
        Relationships: []
      }
      newsletter_deliveries: {
        Row: NewsletterDelivery & Record<string, unknown>
        Insert: Partial<Pick<NewsletterDelivery, 'id' | 'created_at' | 'updated_at' | 'delivery_type' | 'status' | 'event_summary'>> &
          Pick<NewsletterDelivery, 'subject' | 'from_email' | 'recipient'> &
          Partial<Omit<NewsletterDelivery, 'id' | 'subject' | 'from_email' | 'recipient' | 'created_at' | 'updated_at'>>
        Update: Partial<Omit<NewsletterDelivery, 'id' | 'created_at' | 'updated_at'>>
        Relationships: []
      }
      newsletter_delivery_events: {
        Row: NewsletterDeliveryEvent & Record<string, unknown>
        Insert: Partial<Pick<NewsletterDeliveryEvent, 'id' | 'created_at' | 'raw_payload'>> &
          Pick<NewsletterDeliveryEvent, 'delivery_id' | 'event' | 'recipient' | 'event_timestamp'>
        Update: Partial<Omit<NewsletterDeliveryEvent, 'id' | 'created_at'>>
        Relationships: []
      }
      recruiting_settings: {
        Row: { key: string; value: string; updated_at: string } & Record<string, unknown>
        Insert: Pick<{ key: string; value: string; updated_at: string }, 'key' | 'value'> & Partial<Omit<{ key: string; value: string; updated_at: string }, 'key' | 'value'>>
        Update: Partial<Omit<{ key: string; value: string; updated_at: string }, 'key'>>
        Relationships: []
      }
      recruiting_form_versions: {
        Row: RecruitingFormVersionRow & Record<string, unknown>
        Insert: Pick<RecruitingFormVersionRow, 'version' | 'definition'> & Partial<Omit<RecruitingFormVersionRow, 'version' | 'definition'>>
        Update: Partial<Omit<RecruitingFormVersionRow, 'version'>>
        Relationships: []
      }
      recruiting_cycles: {
        Row: RecruitingCycleRow & Record<string, unknown>
        Insert: Pick<RecruitingCycleRow, 'id' | 'name' | 'opens_at' | 'closes_at' | 'screening_due_at'> & Partial<Omit<RecruitingCycleRow, 'id' | 'name' | 'opens_at' | 'closes_at' | 'screening_due_at'>>
        Update: Partial<Omit<RecruitingCycleRow, 'id' | 'created_at'>>
        Relationships: []
      }
      recruiting_applications: {
        Row: RecruitingApplicationRow & Record<string, unknown>
        Insert: Pick<RecruitingApplicationRow, 'cycle_id' | 'reference' | 'full_name' | 'email' | 'email_normalized'> & Partial<Omit<RecruitingApplicationRow, 'cycle_id' | 'reference' | 'full_name' | 'email' | 'email_normalized'>>
        Update: Partial<Omit<RecruitingApplicationRow, 'cycle_id' | 'id' | 'created_at'>>
        Relationships: []
      }
      recruiting_reviews: {
        Row: RecruitingReviewRow & Record<string, unknown>
        Insert: Pick<RecruitingReviewRow, 'cycle_id' | 'application_id' | 'reviewer_member_id' | 'state'> & Partial<Omit<RecruitingReviewRow, 'cycle_id' | 'application_id' | 'reviewer_member_id' | 'state'>>
        Update: Partial<Omit<RecruitingReviewRow, 'id' | 'created_at'>>
        Relationships: []
      }
      recruiting_potential_marks: {
        Row: RecruitingPotentialMarkRow & Record<string, unknown>
        Insert: Pick<RecruitingPotentialMarkRow, 'cycle_id' | 'application_id' | 'member_id'> & Partial<Omit<RecruitingPotentialMarkRow, 'cycle_id' | 'application_id' | 'member_id'>>
        Update: Partial<Omit<RecruitingPotentialMarkRow, 'application_id' | 'member_id'>>
        Relationships: []
      }
      recruiting_notes: {
        Row: RecruitingNoteRow & Record<string, unknown>
        Insert: Pick<RecruitingNoteRow, 'cycle_id' | 'application_id' | 'body'> & Partial<Omit<RecruitingNoteRow, 'cycle_id' | 'application_id' | 'body'>>
        Update: Partial<Omit<RecruitingNoteRow, 'id' | 'created_at'>>
        Relationships: []
      }
      recruiting_messages: {
        Row: RecruitingMessageRow & Record<string, unknown>
        Insert: Pick<RecruitingMessageRow, 'cycle_id' | 'application_id'> & Partial<Omit<RecruitingMessageRow, 'cycle_id' | 'application_id'>>
        Update: Partial<Omit<RecruitingMessageRow, 'id' | 'created_at'>>
        Relationships: []
      }
      recruiting_email_templates: {
        Row: RecruitingEmailTemplateRow & Record<string, unknown>
        Insert: Pick<RecruitingEmailTemplateRow, 'key' | 'subject' | 'body_md'> & Partial<Omit<RecruitingEmailTemplateRow, 'key' | 'subject' | 'body_md'>>
        Update: Partial<Omit<RecruitingEmailTemplateRow, 'key'>>
        Relationships: []
      }
      recruiting_events: {
        Row: RecruitingEventRow & Record<string, unknown>
        Insert: Pick<RecruitingEventRow, 'cycle_id' | 'type'> & Partial<Omit<RecruitingEventRow, 'cycle_id' | 'type'>>
        Update: Partial<Omit<RecruitingEventRow, 'id' | 'created_at'>>
        Relationships: []
      }
      recruiting_saved_views: {
        Row: RecruitingSavedViewRow & Record<string, unknown>
        Insert: Pick<RecruitingSavedViewRow, 'owner_member_id' | 'name'> & Partial<Omit<RecruitingSavedViewRow, 'owner_member_id' | 'name'>>
        Update: Partial<Omit<RecruitingSavedViewRow, 'id' | 'created_at'>>
        Relationships: []
      }
      recruiting_gmail_sync: {
        Row: RecruitingGmailSyncRow & Record<string, unknown>
        Insert: Partial<RecruitingGmailSyncRow>
        Update: Partial<Omit<RecruitingGmailSyncRow, 'id'>>
        Relationships: []
      }
      recruiting_submission_attempts: {
        Row: { id: number; fingerprint_hash: string; created_at: string } & Record<string, unknown>
        Insert: Pick<{ id: number; fingerprint_hash: string; created_at: string }, 'fingerprint_hash'> & Partial<Omit<{ id: number; fingerprint_hash: string; created_at: string }, 'fingerprint_hash'>>
        Update: Partial<Omit<{ id: number; fingerprint_hash: string; created_at: string }, 'id'>>
        Relationships: []
      }
    }
    Views: {
      recruiting_public_cycle: {
        Row: RecruitingPublicCycle & Record<string, unknown>
        Relationships: []
      }
    }
    Functions: {
      check_email_can_manage_coffee_chats: {
        Args: { check_email: string }
        Returns: boolean
      }
      check_email_can_manage_nft_requests: {
        Args: { check_email: string }
        Returns: boolean
      }
      can_manage_nft_requests: {
        Args: never
        Returns: boolean
      }
      check_email_can_manage_newsletter: {
        Args: { check_email: string }
        Returns: boolean
      }
      commit_coffee_chat_pairing: {
        Args: { target_round_id: string; pair_rows: Json }
        Returns: number
      }
      has_special_access: {
        Args: never
        Returns: boolean
      }
      recruiting_member_can: {
        Args: { p_member_id: number; p_capability: string }
        Returns: boolean
      }
      check_email_can_manage_recruiting: {
        Args: { check_email: string }
        Returns: boolean
      }
      recruiting_cycle_phase: {
        Args: { p_cycle_id: string }
        Returns: string
      }
      recruiting_create_cycle: {
        Args: { p_actor_member_id: number; p_id: string; p_name: string; p_opens_at: string; p_closes_at: string; p_screening_due_at: string; p_automation_enabled?: boolean }
        Returns: RecruitingCycleResult
      }
      recruiting_update_cycle_dates: {
        Args: { p_actor_member_id: number; p_id: string; p_opens_at: string; p_closes_at: string; p_screening_due_at: string; p_name?: string | null; p_automation_enabled?: boolean | null }
        Returns: RecruitingCycleResult
      }
      recruiting_set_booking_url: {
        Args: { p_actor_member_id: number; p_url: string | null }
        Returns: RecruitingBookingUrlResult
      }
      recruiting_submit_application: {
        Args: { p_payload: Json; p_cv_path: string; p_client_fingerprint: string; p_idempotency_key?: string | null }
        Returns: RecruitingSubmitResult
      }
      recruiting_withdraw_preview: {
        Args: { p_token: string }
        Returns: RecruitingWithdrawPreviewResult
      }
      recruiting_withdraw_application: {
        Args: { p_token: string }
        Returns: RecruitingWithdrawResult
      }
      recruiting_transition: {
        Args: { p_actor_member_id: number; p_application_id: string; p_action: string; p_payload?: Json; p_expected_updated_at?: string | null }
        Returns: RecruitingTransitionResult
      }
      recruiting_add_manual_application: {
        Args: { p_actor_member_id: number; p_cycle_id: string; p_payload: Json; p_cv_path?: string | null }
        Returns: RecruitingManualApplicationResult
      }
      recruiting_submit_review: {
        Args: { p_actor_member_id: number; p_application_id: string; p_state: string; p_scores?: Json; p_recommendation?: string | null; p_comment?: string | null }
        Returns: RecruitingReviewResult
      }
      recruiting_toggle_potential: {
        Args: { p_actor_member_id: number; p_application_id: string }
        Returns: RecruitingTogglePotentialResult
      }
      recruiting_add_note: {
        Args: { p_actor_member_id: number; p_application_id: string; p_body: string }
        Returns: RecruitingNoteResult
      }
      recruiting_update_template: {
        Args: { p_actor_member_id: number; p_key: string; p_subject: string; p_body_md: string }
        Returns: RecruitingTemplateUpdateResult
      }
      recruiting_publish_form_version: {
        Args: { p_actor_member_id: number; p_cycle_id: string; p_base_version: number; p_definition: Json }
        Returns: RecruitingFormPublishResult
      }
      recruiting_check_form_definition: {
        Args: { p_base: Json | null; p_definition: Json }
        Returns: Json | null
      }
      recruiting_claim_messages: {
        Args: { p_limit?: number; p_message_id?: string | null }
        Returns: RecruitingMessageRow[]
      }
      recruiting_mark_message_sent: {
        Args: { p_id: string; p_gmail_message_id: string; p_gmail_thread_id: string; p_subject: string; p_html: string; p_text: string; p_from_email?: string | null }
        Returns: RecruitingMarkSentResult
      }
      recruiting_mark_message_failed: {
        Args: { p_id: string; p_error: string }
        Returns: RecruitingMarkFailedResult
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
