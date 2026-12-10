'use client';
import { supabase } from '../supabase/client';
import type { Page } from '../hooks';
import type { ConversationListItem, LostReasonRow, Pipeline, PipelineStage, StageCountRow, StageFunnelRow, Vertical } from '../types';
import type { BrandFilter } from '../session';

export interface StageWithPipeline extends PipelineStage {
  pipeline: Pick<Pipeline, 'id' | 'country' | 'vertical' | 'name'>;
}

/** All active stages of the country's pipelines, ordered by vertical and position. */
export async function fetchStages(country: string): Promise<StageWithPipeline[]> {
  const { data, error } = await supabase()
    .from('pipeline_stages')
    .select('*, pipeline:pipelines!inner(id, country, vertical, name)')
    .eq('pipeline.country', country)
    .eq('pipeline.active', true)
    .eq('active', true)
    .order('position');
  if (error) throw error;
  return (data ?? []) as StageWithPipeline[];
}

/** Admin/supervisor rename (pipeline_stages.name is editable; the AI uses `key`). */
export async function renameStage(stageId: string, name: string): Promise<void> {
  const { error } = await supabase().from('pipeline_stages').update({ name }).eq('id', stageId);
  if (error) throw error;
}

/** «Asesor» filter on the board: everyone, my conversations, unassigned (a person must take them), the AI's, or one
 *  advisor's (supervisors; `u:<user id>`). Same rule in admin_stage_counts (0440) so the counters match the cards. */
export type OwnerFilter = 'all' | 'mine' | 'unassigned' | 'ai' | `u:${string}`;
const ownerParam = (o: OwnerFilter) => (o === 'all' ? undefined : o.startsWith('u:') ? o.slice(2) : o);

export async function fetchStageCounts(country: string, brand: BrandFilter, vertical: Vertical | null, owner: OwnerFilter = 'all', label: string | null = null): Promise<StageCountRow[]> {
  // eslint-disable-next-line @typescript-eslint/no-explicit-any -- p_label (0483) is newer than the generated types
  const { data, error } = await (supabase() as any).rpc('admin_stage_counts', {
    p_country: country,
    p_brand: brand === 'all' ? undefined : brand,
    p_vertical: vertical ?? undefined,
    p_owner: ownerParam(owner),
    p_label: label ?? undefined,
  });
  if (error) throw error;
  return (data ?? []) as StageCountRow[];
}

export interface CardCursor {
  ts: string;
  id: string;
}
const CARD_PAGE = 8;

/** 0539: First page of cards for ALL stages of a vertical in a single RPC (SECURITY INVOKER → respects RLS). */
export async function fetchStageBoardCards(
  country: string,
  brand: BrandFilter,
  vertical: Vertical,
  owner: OwnerFilter = 'all',
  label: string | null = null,
  perStage = CARD_PAGE,
): Promise<Map<string, Page<ConversationListItem, CardCursor>>> {
  // eslint-disable-next-line @typescript-eslint/no-explicit-any -- 0539 RPC newer than generated types
  const { data, error } = await (supabase() as any).rpc('admin_stage_board_cards', {
    p_country: country,
    p_brand: brand === 'all' ? undefined : brand,
    p_vertical: vertical,
    p_owner: ownerParam(owner),
    p_label: label ?? undefined,
    p_per_stage: perStage,
  });
  if (error) throw error;
  const grouped = new Map<string, ConversationListItem[]>();
  for (const r of (data ?? []) as { stage_id: string; conv: ConversationListItem }[]) {
    const arr = grouped.get(r.stage_id);
    if (arr) arr.push(r.conv);
    else grouped.set(r.stage_id, [r.conv]);
  }
  const out = new Map<string, Page<ConversationListItem, CardCursor>>();
  for (const [stId, rows] of grouped) {
    const last = rows[rows.length - 1];
    out.set(stId, { rows, next: rows.length === perStage && last?.stage_entered_at ? { ts: last.stage_entered_at, id: last.id } : null });
  }
  return out;
}

/** Open stages: unresolved conversations. Terminal stages (won/lost/closed): entered in the last 30 days (same rule as admin_stage_counts). */
export async function fetchStageCards(
  country: string,
  brand: BrandFilter,
  stage: Pick<PipelineStage, 'id' | 'kind'>,
  cursor: CardCursor | null,
  owner: OwnerFilter = 'all',
  userId: string | null = null,
  label: string | null = null,
): Promise<Page<ConversationListItem, CardCursor>> {
  let q = supabase().from('conversations').select('*, contact:contacts(id, name, phone_e164)').eq('country', country).eq('stage_id', stage.id);
  q = stage.kind === 'open' ? q.neq('status', 'resolved') : q.gte('stage_entered_at', new Date(Date.now() - 30 * 86400000).toISOString());
  if (brand !== 'all') q = q.eq('brand', brand);
  if (label) q = q.contains('labels', [label]);
  if (owner === 'mine') q = q.eq('assignee_user_id', userId ?? '00000000-0000-0000-0000-000000000000');
  else if (owner === 'unassigned') q = q.is('assignee_user_id', null).eq('handled_by', 'human');
  else if (owner === 'ai') q = q.eq('handled_by', 'ai');
  else if (owner.startsWith('u:')) q = q.eq('assignee_user_id', owner.slice(2));
  if (cursor) q = q.or(`stage_entered_at.gt."${cursor.ts}",and(stage_entered_at.eq."${cursor.ts}",id.gt.${cursor.id})`);
  const { data, error } = await q.order('stage_entered_at', { ascending: true, nullsFirst: false }).order('id').limit(CARD_PAGE);
  if (error) throw error;
  const rows = (data ?? []) as ConversationListItem[];
  const last = rows[rows.length - 1];
  return { rows, next: rows.length === CARD_PAGE && last?.stage_entered_at ? { ts: last.stage_entered_at, id: last.id } : null };
}

export interface FunnelData {
  stages: StageFunnelRow[];
  lost: LostReasonRow[];
}
export async function fetchFunnel(country: string, brand: BrandFilter, vertical: Vertical, fromIso: string, toIso: string): Promise<FunnelData> {
  const args = { p_country: country, p_brand: (brand === 'all' ? null : brand) as string /* null = both brands */, p_vertical: vertical, p_from: fromIso, p_to: toIso };
  const [f, l] = await Promise.all([supabase().rpc('admin_stage_funnel', args), supabase().rpc('admin_lost_reasons', args)]);
  if (f.error) throw f.error;
  if (l.error) throw l.error;
  return { stages: (f.data ?? []) as StageFunnelRow[], lost: (l.data ?? []) as LostReasonRow[] };
}

/** Cashea order of each card (0467): one per conversation, the live one first. Read-only copy of Cashea. */
export type CardCashea = {
  conversation_id: string;
  order_id: number;
  status: string | null;
  delivery_status: string | null;
  cancellation_origin: string | null;
  synced_at: string;
  odoo_ref: string | null;
  odoo_state: string | null;
  orders: number;
};
export async function fetchCardsCashea(ids: string[]): Promise<Map<string, CardCashea>> {
  if (!ids.length) return new Map();
  const { data, error } = await supabase().rpc('cards_cashea' as never, { p_ids: ids.slice(0, 300) } as never);
  if (error) throw error;
  return new Map(((data ?? []) as CardCashea[]).map((r) => [r.conversation_id, r]));
}
