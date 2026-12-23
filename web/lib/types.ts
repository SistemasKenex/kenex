// Kenex · Types for the data contract (docs/CONTRATO-DATOS.md v1, 5-dic-2026).
// Hand-written for phase A. In phase B these row types are cross-checked against
// `npx supabase gen types typescript --project-id pfmorgdfdalskqetysax > lib/database.types.ts`.

export type UUID = string;
export type ISODate = string; // timestamptz as returned by PostgREST
export type Json = string | number | boolean | null | { [k: string]: Json | undefined } | Json[];

// ---------- Closed values (check constraints) ----------
/** Funnels. Warranties have two (0604): `garantias` is retail. */
export const VERTICALS = ['ventas', 'pedidos', 'garantias', 'garantias_mayor', 'info'] as const;
export type Vertical = (typeof VERTICALS)[number];
/** Topics of the knowledge base: both warranty funnels share one. */
export const KB_TOPICS = ['ventas', 'pedidos', 'garantias', 'info'] as const;
export type KbTopic = (typeof KB_TOPICS)[number];
export const CHANNEL_KINDS = ['whatsapp', 'instagram', 'webchat'] as const;
export type ChannelKind = (typeof CHANNEL_KINDS)[number];
export const ROLES = ['admin', 'supervisor', 'agent', 'campaigns'] as const;
export type Role = (typeof ROLES)[number];
export type PresenceStatus = 'online' | 'away' | 'offline';
export const CONVERSATION_STATUSES = ['open', 'pending', 'snoozed', 'resolved'] as const;
export type ConversationStatus = (typeof CONVERSATION_STATUSES)[number];
export type HandledBy = 'ai' | 'human';
export type AiMode = 'off' | 'shadow' | 'auto';
export type Direction = 'in' | 'out';
export type AuthorType = 'contact' | 'ai' | 'user' | 'system';
export type MessageKind = 'text' | 'image' | 'audio' | 'video' | 'document' | 'product_card' | 'template' | 'note' | 'event';
export type StageKind = 'open' | 'won' | 'lost' | 'closed';
export type StageActor = 'ai' | 'rule' | 'user';
export type KbStatus = 'draft' | 'published' | 'archived';
export type KbSectionStatus = 'draft' | 'published';
export type KbAudience = 'cliente' | 'interno';
export type KbAssetKind = 'video' | 'image' | 'pdf';
export type CommerceKind = 'shopify' | 'odoo';
export type AiOutcome = 'answered' | 'handoff' | 'silent' | 'blocked' | 'error' | 'shadow';
export type AssignmentReason = 'ai_handoff' | 'new' | 'returning' | 'reassign_idle' | 'manual' | 'shift_end' | 'take' | 'rebalance';
export type AssignmentResult = 'assigned' | 'queued' | 'failed';
export type BrandCode = 'cubitt' | 'casio';

// ---------- Configuration ----------
export interface Country {
  code: string;
  name: string;
  timezone: string;
  currency: string;
  locale: string;
  ai_enabled: boolean;
  marketing_enabled: boolean;
  active: boolean;
}
export interface Brand {
  code: BrandCode | string;
  name: string;
}
export interface CountryBrand {
  country: string;
  brand: string;
  store_url: string | null;
  store_domain: string | null;
  whatsapp_public: string | null;
  active: boolean;
}
export interface Setting {
  key: string;
  value: Json;
  updated_at: ISODate;
}

// ---------- Users and routing ----------
export interface Profile {
  id: UUID;
  full_name: string | null;
  email: string | null;
  avatar_url: string | null;
  is_platform_admin: boolean;
  active: boolean;
}
export interface Membership {
  id: UUID;
  user_id: UUID;
  country: string | null; // null = all countries
  role: Role;
  max_concurrent: number;
  active: boolean;
  brands?: string[] | null; // 0446: null = both brands (admins always see both)
  role_id?: string | null; // 0477: role of Roles y permisos
  verticals?: string[] | null; // 0477: funnels this person works; null = all
  labels?: string[] | null; // 0477: conversation labels this person works; null = all
}
export interface UserPresence {
  user_id: UUID;
  status: PresenceStatus;
  last_seen_at: ISODate | null;
}
export interface Queue {
  id: UUID;
  country: string;
  name: string;
  brand: string | null;
  channel_kind: ChannelKind | null;
  vertical: Vertical | null;
  sla_first_reply_min: number | null;
  active: boolean;
}
export interface QueueMember {
  id: UUID;
  queue_id: UUID;
  user_id: UUID;
  active: boolean;
  last_assigned_at: ISODate | null;
}
export interface Shift {
  id: UUID;
  user_id: UUID;
  weekday: number;
  start_time: string;
  end_time: string;
}
export interface Absence {
  id: UUID;
  user_id: UUID;
  starts_at: ISODate;
  ends_at: ISODate;
  reason: string | null;
}
export interface AssignmentEvent {
  id: UUID;
  conversation_id: UUID;
  queue_id: UUID | null;
  user_id: UUID | null;
  reason: AssignmentReason | string;
  result: AssignmentResult | string;
  eligible_count: number | null;
  country?: string | null;
  actor_id?: UUID | null;
  detail?: Json;
  created_at: ISODate;
}
/** Row returned by RPC next_eligible(p_queue_id, p_n) (0011_rpc_assignment.sql). */
export interface NextEligibleRow {
  pos: number;
  user_id: UUID;
  full_name: string | null;
  open_count: number;
  max_concurrent: number;
  last_assigned_at: ISODate | null;
}

// ---------- Channels ----------
export interface ChannelAccount {
  id: UUID;
  country: string;
  brand: string | null;
  kind: ChannelKind;
  name: string;
  external_id: string | null;
  waba_id: string | null;
  config: Json;
  token_secret_name: string | null;
  status: string | null;
  created_at: ISODate;
}
export interface Inbox {
  id: UUID;
  country: string;
  brand: string | null;
  channel_account_id: UUID | null;
  name: string;
  ai_mode: AiMode;
  debounce_ms: number | null;
  queue_id: UUID | null;
  active: boolean;
}
export interface ChatLink {
  id: UUID;
  inbox_id: UUID;
  country: string;
  brand: string | null;
  slug: string;
  title: string | null;
  welcome_text: string | null;
  source: string | null;
  utm: Json;
  prechat: Json;
  active: boolean;
  created_by: UUID | null;
  created_at: ISODate;
}

// ---------- Contacts and conversations ----------
export interface Contact {
  id: UUID;
  country: string;
  name: string | null;
  phone_e164: string | null;
  email: string | null;
  doc_last4: string | null;
  attrs: Json;
  odoo_partner_id: number | null;
  shopify_customer_id: string | null;
  merged_into: UUID | null;
  created_at: ISODate;
  updated_at: ISODate;
}
export interface ContactIdentity {
  id: UUID;
  contact_id: UUID;
  channel_account_id: UUID;
  external_id: string;
  verified_level: number;
}
export interface Conversation {
  id: UUID;
  number: number;
  country: string;
  brand: string | null;
  inbox_id: UUID | null;
  contact_id: UUID | null;
  channel_kind: ChannelKind;
  status: ConversationStatus;
  handled_by: HandledBy;
  ai_paused: boolean;
  /** First public reply of a person after the last AI handoff (0430); null = the AI keeps answering meanwhile. */
  human_replied_at?: string | null;
  assignee_user_id: UUID | null;
  queue_id: UUID | null;
  chat_link_id: UUID | null;
  vertical: Vertical | null;
  intent: string | null;
  stage_id: UUID | null;
  stage_entered_at: ISODate | null;
  stage_actor: StageActor | null;
  assigned_at: ISODate | null;
  snoozed_until: ISODate | null;
  outcome: string | null;
  sentiment: string | null;
  summary: string | null;
  products: string[] | null;
  order_refs: string[] | null;
  labels: string[] | null;
  identity_level: number;
  last_message_at: ISODate | null;
  /** Kept by the messages trigger (0019): public messages only; null when the message has no text. */
  last_message_preview?: string | null;
  last_message_author_type?: AuthorType | null;
  last_message_kind?: MessageKind | null;
  last_message_direction?: Direction | null;
  last_inbound_at: ISODate | null;
  agent_due_at: ISODate | null;
  agent_lock_until: ISODate | null;
  window_expires_at: ISODate | null;
  first_reply_at: ISODate | null;
  resolved_at: ISODate | null;
  cost_ai_usd: number;
  created_at: ISODate;
  updated_at: ISODate;
}
/** Conversation row with the embedded contact used by list views. */
export interface ConversationListItem extends Conversation {
  contact: Pick<Contact, 'id' | 'name' | 'phone_e164'> | null;
}
export interface ProductCardPayload {
  title?: string;
  image_url?: string | null;
  price_usd?: number | null;
  compare_at_usd?: number | null;
  url?: string | null;
  color?: string | null;
  available?: boolean | null;
  low_stock?: boolean | null;
  variant_gid?: string | null;
  product_gid?: string | null;
  subtitle?: string | null;
  /** "Bs 161.838,37 a tasa BCV del 04/12/2026" (motor, docs/MOTOR.md) or null when the rate is too old. */
  bs_label?: string | null;
  /** Cart (contrato Carrito): variant_gid above + its numeric id. */
  legacy_id?: string | number | null;
  variant_id?: string | number | null;
  variant_title?: string | null;
}

/** Item of the conversational cart as returned by webchat cart_* actions. */
export interface CartItem {
  variant_gid: string;
  title: string;
  variant_title?: string | null;
  image_url?: string | null;
  qty: number;
  price_usd: number | null;
  available?: boolean | null;
}
export interface CartState {
  items: CartItem[];
  subtotal_usd: number;
  bs_label?: string | null;
  checkout_url?: string | null;
  /** Texts of items excluded from the link because they ran out (cart_get verifies live). */
  unavailable?: string[];
  /** "En el carrito eliges si pagas en bolívares (…) o en divisas." */
  payment_note?: string | null;
}
/** payload.cart_checkout of the closing message (the agent sends the real checkout link). */
export interface CartCheckoutPayload {
  url: string;
  items: { title?: string; product_title?: string; variant_title?: string | null; qty: number; price_usd?: number | null; image_url?: string | null }[];
  subtotal_usd?: number | null;
  bs_label?: string | null;
  unavailable?: string[];
  payment_note?: string | null;
  /** cart = summary after the cart changed (link to the store's cart page); checkout = payment link (default). */
  stage?: 'cart' | 'checkout';
}
/** Row of conversation_cart_items (read by the inbox). */
export interface ConversationCartItem {
  id?: string;
  conversation_id: string;
  variant_gid: string;
  legacy_id: string | number | null;
  product_title: string | null;
  variant_title: string | null;
  image_url: string | null;
  qty: number;
  price_usd: number | null;
  added_by: string | null;
  created_at?: string;
  updated_at?: string;
}
export interface Message {
  id: UUID;
  conversation_id: UUID;
  country: string;
  direction: Direction;
  author_type: AuthorType;
  author_id: UUID | null;
  kind: MessageKind;
  is_private: boolean;
  body: string | null;
  payload: Json;
  external_id: string | null;
  client_msg_id: string | null;
  delivery_status: string | null;
  ai_run_id: UUID | null;
  /** 0507: channel the message went through (a conversation can mix web chat and WhatsApp) */
  channel_kind?: string | null;
  created_at: ISODate;
}
export interface Media {
  id: UUID;
  message_id: UUID;
  conversation_id: UUID;
  country: string;
  storage_path: string | null;
  mime: string | null;
  bytes: number | null;
  duration_s: number | null;
  purge_after: ISODate | null;
  transcript: string | null;
  transcript_lang: string | null;
  stt_status: string | null;
  stt_model: string | null;
  stt_ms: number | null;
  created_at: ISODate;
}
export interface Handoff {
  id: UUID;
  conversation_id: UUID;
  country: string;
  reason: string | null;
  summary: string | null;
  ai_run_id: UUID | null;
  created_at: ISODate;
  taken_by: UUID | null;
  taken_at: ISODate | null;
}

// ---------- Stages ----------
export interface Pipeline {
  id: UUID;
  country: string;
  vertical: Vertical;
  name: string;
  active: boolean;
}
export interface PipelineStage {
  id: UUID;
  pipeline_id: UUID;
  position: number;
  key: string;
  name: string;
  kind: StageKind;
  color: string | null;
  sla_minutes: number | null;
  active: boolean;
}
export interface StageEvent {
  id: UUID;
  conversation_id: UUID;
  country: string;
  from_stage: UUID | null;
  to_stage: UUID | null;
  from_key: string | null;
  to_key: string | null;
  actor: StageActor;
  actor_id: UUID | null;
  reason: string | null;
  created_at: ISODate;
}
/** Row of RPC admin_stage_counts (supabase/migrations/0200_admin_read_rpcs.sql). */
export interface StageCountRow {
  stage_id: UUID;
  open_count: number;
  ai_count: number;
  oldest_entered_at: ISODate | null;
  /** Conversations a person owes a reply (0435). */
  waiting_count?: number;
}
/** Result of RPC admin_ai_usage (0444): AI spend for a period, days cut in the country's timezone. */
export interface AiUsage {
  tz: string;
  from: string;
  to: string;
  elapsed_days: number;
  active_days: number; // since the first turn of the period
  month_days: number;
  turns: number;
  convs: number;
  cost: number;
  tokens_in: number;
  tokens_out: number;
  cache_read: number;
  cache_write: number;
  latency_avg: number | null;
  latency_p90: number | null;
  days: { d: string; turns: number; cost: number; convs: number }[];
  models: { model: string; turns: number; cost: number }[];
  outcomes: { outcome: AiOutcome; n: number }[];
  brands: { brand: string | null; turns: number; cost: number }[];
}
/** Row of RPC admin_stage_funnel. */
export interface StageFunnelRow {
  stage_id: UUID;
  stage_key: string;
  stage_name: string;
  position: number;
  kind: StageKind;
  reached: number;
  reached_by_ai: number;
  reached_by_user: number;
  reached_by_rule: number;
}
export interface LostReasonRow {
  reason: string;
  n: number;
}
export interface InboxCounts {
  mine: number;
  unassigned: number;
  ai: number;
  waiting: number;
  all: number;
  /** mine and a person (me) owes the customer a reply */
  todo: number;
}

// ---------- Knowledge base ----------
export interface KbDocument {
  id: UUID;
  country: string | null;
  brand: string | null;
  vertical: Vertical | string | null;
  slug: string;
  title: string;
  description: string | null;
  source_file: string | null;
  source_kind: string | null;
  status: KbStatus;
  created_at: ISODate;
  updated_at: ISODate;
  updated_by: UUID | null;
}
export interface KbSection {
  id: UUID;
  document_id: UUID;
  position: number;
  heading: string | null;
  body_md: string | null;
  tags: string[] | null;
  audience: KbAudience;
  status: KbSectionStatus;
  version: number;
  verified_by: UUID | null;
  verified_at: ISODate | null;
  /** Stable key when the section comes from kb/**.md (null = created in the admin). */
  key: string | null;
  change_note: string | null;
  updated_at: ISODate;
  updated_by: UUID | null;
}
export interface KbSectionVersion {
  id: UUID;
  section_id: UUID;
  version: number;
  heading: string | null;
  body_md: string | null;
  status: KbSectionStatus | null;
  tags: string[] | null;
  audience: KbAudience | null;
  edited_by: UUID | null;
  edited_at: ISODate;
  change_note: string | null;
}
export interface KbAsset {
  id: UUID;
  document_id: UUID;
  section_id: UUID | null;
  kind: KbAssetKind;
  title: string | null;
  storage_path: string;
  mime: string | null;
  bytes: number | null;
  send_caption: string | null;
  created_at: ISODate;
}
/** Row of RPC kb_search. */
export interface KbSearchRow {
  id: UUID;
  document_id: UUID;
  document_slug: string;
  document_title: string;
  vertical: string | null;
  heading: string | null;
  body_md: string | null;
  tags: string[] | null;
  audience: KbAudience | string;
  rank: number;
}

// ---------- Commerce ----------
export interface CommerceConnection {
  id: UUID;
  country: string;
  brand: string | null;
  kind: CommerceKind;
  name: string;
  base_url: string | null;
  config: Json;
  secret_prefix: string | null;
  read_only: boolean;
  status: string | null;
  last_sync_at: ISODate | null;
}
export interface CatalogVariant {
  id: UUID;
  product_id: UUID;
  variant_gid: string;
  legacy_id: number | null;
  sku: string | null;
  title: string | null;
  options: Json;
  color_es: string | null;
  price_usd: number | null;
  compare_at_usd: number | null;
  available: boolean;
  low_stock: boolean;
  image_url: string | null;
  updated_at: ISODate;
}
export interface CatalogProduct {
  id: UUID;
  connection_id: UUID;
  country: string;
  brand: string | null;
  product_gid: string;
  handle: string | null;
  title: string;
  product_type: string | null;
  vendor: string | null;
  tags: string[] | null;
  status: string | null;
  url: string | null;
  description_text: string | null;
  specs: Json;
  family_code: string | null;
  image_url: string | null;
  search_text: string | null;
  updated_at: ISODate;
}
export interface CatalogProductWithVariants extends CatalogProduct {
  variants: Pick<CatalogVariant, 'id' | 'sku' | 'color_es' | 'price_usd' | 'compare_at_usd' | 'available' | 'low_stock' | 'image_url'>[];
}
/** Order card returned by Edge Function commerce-lookup (shape in docs/CAMBIOS-CONTRATO.md). */
export interface CommerceOrder {
  source: 'odoo' | 'shopify';
  ref: string;
  date?: string | null;
  status?: string | null;
  total?: number | null;
  currency?: string | null;
  items?: string[] | null;
  invoice_status?: string | null;
  dispatch?: { agency?: string | null; label_agency?: string | null; tracking?: string | null; status?: string | null; date?: string | null } | null;
  /** The same order in Cashea (copy refreshed from the Cashea API), when Odoo has the Cashea order number. */
  cashea?: {
    order?: string;
    found: boolean;
    status?: string | null;
    delivery?: string | null;
    channel?: string | null;
    date?: string | null;
    synced_min?: number | null;
    cancelled_who?: string | null;
    mismatch?: string | null;
  } | null;
  url?: string | null;
  /** Assigned to the conversation by hand (0453): who and when. */
  /** source (0456): manual = an advisor assigned it; auto = detected after a purchase link; consulta = the customer asked
   *  about it (postventa, not a sale). matched_by: how auto-detection found it. */
  linked?: { ref: string; by: string | null; at: string; source?: 'manual' | 'auto' | 'consulta'; matched_by?: string | null; case_number?: number | null } | null;
}

/** «Asignar orden»: a search result from Odoo (read only). */
/** A Cashea order that is not in Odoo (nor a web order): shown so the advisor sees it exists (7-dic). Not assignable. */
export interface CasheaOnlyHit {
  order: string;
  status: string | null;
  delivery: string | null;
  channel: string | null;
  store: string | null;
  brand: string | null;
  date: string | null;
  products: string[];
  /** Who cancelled it in Cashea and why (0464): who = el cliente | Cashea | la tienda; by = store or cashier as Cashea sends it. */
  cancelled?: { who: string | null; by: string | null; reason: string | null; at: string | null };
}
export interface OdooOrderHit {
  ref: string;
  odoo_id: number;
  kind: string;
  cashea: string | null;
  date: string | null;
  status: string;
  total: number;
  currency: string | null;
  customer: string | null;
}

// ---------- Agent ----------
export interface AiProfile {
  id: UUID;
  country: string;
  brand: string | null;
  version: number;
  model: string;
  system_prompt: string | null;
  settings: Json;
  active: boolean;
  created_at: ISODate;
}
export interface AiRun {
  id: UUID;
  conversation_id: UUID | null;
  country: string;
  brand: string | null;
  model: string | null;
  profile_version: number | null;
  vertical: Vertical | null;
  intent: string | null;
  stage_key: string | null;
  tokens_in: number | null;
  tokens_cache_read: number | null;
  tokens_cache_write: number | null;
  tokens_out: number | null;
  cost_usd: number | null;
  latency_ms: number | null;
  tools: Json;
  outcome: AiOutcome;
  guard_flags: string[] | null;
  error: string | null;
  created_at: ISODate;
}
export interface ToolCall {
  id: UUID;
  ai_run_id: UUID;
  conversation_id: UUID | null;
  country: string;
  tool: string;
  args: Json;
  ok: boolean;
  latency_ms: number | null;
  result_summary: string | null;
  created_at: ISODate;
}
export interface ContactMemory {
  id: UUID;
  contact_id: UUID;
  country: string;
  facts: Json;
  summary: string | null;
  updated_at: ISODate;
}

// ---------- Global search (RPC search → jsonb, 0012_rpc_stage_and_search.sql) ----------
export interface SearchContact {
  id: UUID;
  country: string;
  name: string | null;
  phone_e164: string | null;
  email: string | null;
  last_message_at: ISODate | null;
}
export interface SearchConversation {
  id: UUID;
  number: number;
  country: string;
  brand: string | null;
  channel_kind: ChannelKind;
  status: ConversationStatus;
  vertical: Vertical | null;
  intent: string | null;
  assignee_user_id: UUID | null;
  last_message_at: ISODate | null;
  order_refs: string[] | null;
  summary: string | null;
  contact_name: string | null;
  contact_phone: string | null;
  matched_by: 'number' | 'order_ref' | 'contact' | 'summary';
}
export interface SearchMessage {
  id: UUID;
  conversation_id: UUID;
  conversation_number: number;
  country: string;
  created_at: ISODate;
  direction: Direction;
  author_type: AuthorType;
  kind: MessageKind;
  is_private: boolean;
  /** Highlight marked with [[ ]] (escape before rendering). */
  snippet: string | null;
}
export interface SearchProduct {
  id: UUID;
  country: string;
  brand: string | null;
  title: string;
  handle: string | null;
  url: string | null;
  image_url: string | null;
  vendor: string | null;
  family_code: string | null;
  status: string | null;
}
/** Order of the operational queue found by the global search (search_orders, 0495). */
export interface SearchOrder {
  key: string;
  brand: string | null;
  odoo_name: string | null;
  client_ref: string | null;
  cashea_order_id: number | null;
  customer_name: string | null;
  phone_e164: string | null;
  stage: string;
  agency: string | null;
  tracking_code: string | null;
  mrw_number: string | null;
  amount: number | null;
  currency: string | null;
  ordered_at: string | null;
  channel: string;
  matched_by: 'pedido' | 'cashea' | 'guia' | 'cedula' | 'telefono' | 'correo' | 'nombre';
}
export interface SearchResult {
  query: string;
  contacts: SearchContact[];
  conversations: SearchConversation[];
  messages: SearchMessage[];
  products: SearchProduct[];
  orders: SearchOrder[];
}

// ---------- Web chat (Edge Function `webchat`) ----------
export interface WebchatStartResponse {
  session_token: string;
  conversation_id: UUID;
  welcome?: string | null;
  brand?: string | null;
  title?: string | null;
}
export interface WebchatMessage {
  id: string;
  direction: Direction;
  author_type: AuthorType;
  kind: MessageKind;
  body: string | null;
  payload?: Json;
  created_at: ISODate;
  client_msg_id?: string | null;
}
export interface WebchatPollResponse {
  messages: WebchatMessage[];
  typing?: boolean;
}

/** RPC admin_analytics (0454): the whole Analítica module in one aggregated read. Times in seconds, money in USD. */
export interface AnalyticsKpis {
  convs: number;
  contacts: number;
  contacts_new: number;
  inbound: number;
  ai_only: number;
  handed: number;
  human: number;
  resolved: number;
  first_resp_p50: number | null;
  human_first_p50: number | null;
  handoffs: number;
  handoffs_answered: number;
  resolution_p50: number | null;
  won: number;
  won_usd: number;
  links: number;
  links_convs: number;
  links_usd: number;
  orders: number;
  orders_usd: number;
  ai_cost: number;
  csat_n: number;
  csat_avg: number | null;
  nps: number | null;
}
export interface AnalyticsKN {
  k: string;
  n: number;
}
export interface AnalyticsAdvisor {
  user_id: UUID;
  name: string;
  assigned: number;
  attended: number;
  msgs: number;
  first_p50: number | null;
  reply_p50: number | null;
  resolved: number;
  open_now: number;
  won: number;
  won_usd: number;
  orders: number;
  csat_n: number;
  csat_avg: number | null;
}
export interface AnalyticsStage {
  key: string;
  name: string;
  kind: StageKind;
  now: number;
  period: number;
}
export interface Analytics {
  tz: string;
  from: string;
  to: string;
  days_n: number;
  brands: string[] | null;
  kpis: AnalyticsKpis;
  prev: AnalyticsKpis;
  daily: { d: string; convs: number; ai_only: number; handoffs: number; won: number; links: number }[];
  heat: { dow: number; h: number; n: number }[];
  by_channel: (AnalyticsKN & { ai_only: number })[];
  by_brand: AnalyticsKN[];
  by_vertical: AnalyticsKN[];
  handoff_reasons: AnalyticsKN[];
  ai: { turns: number; cost: number; msgs: number; latency_p50: number | null; latency_p90: number | null; first_p50: number | null; first_p90: number | null; outcomes: AnalyticsKN[] };
  times: {
    human_first_p50: number | null;
    human_first_p90: number | null;
    handoffs: number;
    handoffs_answered: number;
    handoffs_in_sla: number;
    reply_p50: number | null;
    reply_p90: number | null;
    resolution_p50: number | null;
    resolution_p90: number | null;
  };
  now: { open: number; open_ai: number; awaiting: number; oldest_wait_s: number | null; unassigned: number };
  advisors: AnalyticsAdvisor[];
  sales: {
    funnel: { key: string; name: string; n: number }[];
    convs: number;
    won_any: number;
    lost_any: number;
    won: number;
    won_usd: number;
    won_by_ai: number;
    won_by_user: number;
    lost: number;
    lost_reasons: AnalyticsKN[];
    links: number;
    links_convs: number;
    links_usd: number;
    orders: number;
    orders_convs: number;
    orders_usd: number;
    orders_auto: number;
    orders_from_links: number;
    pago_asistido: number;
    by_brand: { k: string; won: number; won_usd: number; links: number; orders: number; orders_usd: number }[];
    top_products: { k: string; qty: number; usd: number | null }[];
  };
  service: { vertical: 'pedidos' | 'garantias' | 'garantias_mayor'; stages: AnalyticsStage[] | null }[];
  topics: {
    intents: AnalyticsKN[];
    offered: (AnalyticsKN & { convs: number; usd: number | null })[];
    interest: AnalyticsKN[];
    carts: (AnalyticsKN & { qty: number })[];
  };
  csat: { sent: number; answered: number; avg: number | null; nps: number | null; dist: { s: number; n: number }[]; ai: number | null; human: number | null };
  /** 0455: demand vs advisors by hour of day (sums over the period; online over presence_days). */
  staffing: { presence_since: string | null; presence_days: number; hours: { h: number; inbound: number; handoffs: number; online: number; writers: number }[] };
  gaps_n: number;
  /** 0456: orders customers asked about (postventa), not counted as sales. */
  service_orders: { n: number; convs: number };
}
/** RPC admin_kb_gaps (0455): what Nova couldn't answer. */
export interface KbGap {
  at: string;
  conversation_id: UUID;
  number: number;
  brand: string | null;
  kind: 'traspaso' | 'catalogo' | 'kb' | 'sin_dato';
  sub: string | null;
  detail: string | null;
  question: string | null;
}
export interface KbGapInsight {
  id: string | null;
  created_at: string;
  n_items: number;
  date_from?: string;
  date_to?: string;
  result: {
    resumen: string;
    temas: { tema: string; veces: number; ejemplos: string[]; que_documentar: string; conversaciones: number[] }[];
    productos_pedidos: { producto: string; veces: number }[];
  };
}
export interface AnalyticsDigest {
  id: string;
  country: string;
  date_from: string;
  date_to: string;
  narrative: { titular: string; resumen: string; destacados: string[]; alertas: string[]; recomendaciones: string[] } | null;
  data: Analytics;
  emailed_to: string[];
  email_status: string | null;
  created_by: string | null;
  created_at: string;
}
export interface AlertItem {
  id: UUID;
  number: number;
  brand: string | null;
  channel: ChannelKind | null;
  kind: 'sla' | 'sin_asignar' | 'vigilante';
  contact: string;
  assignee: string | null;
  wait_s: number | null;
  sla_min?: number;
  awaiting?: boolean;
  // vigilante (0459): the latest open event of the conversation
  event_id?: UUID;
  event_kind?: 'sin_respuesta' | 'bloqueo' | 'cerrada_sin_responder' | 'auditoria' | 'cerrada_sin_atender' | 'asesor_sin_responder';
  event_action?: 'reintento' | 'traspaso' | 'alerta';
  detail?: { texto?: string; resumen?: string; problemas?: Array<{ tipo: string; detalle: string }> } | null;
}
export interface AlertsSnapshot {
  at: string;
  /** 'mine' = advisor: only the conversations assigned to them (0496) */
  scope?: 'all' | 'mine';
  items: AlertItem[];
}
