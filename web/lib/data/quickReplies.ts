'use client';
// Respuestas rápidas del compositor (0471). Read: every member of the country; write: admin and supervisor (RLS).
import { supabase } from '../supabase/client';

export interface QuickReply {
  id: string;
  country: string;
  brand: string | null; // null = both brands
  title: string;
  shortcut: string;
  body: string;
  active: boolean;
  uses: number;
  last_used_at: string | null;
  updated_at: string;
  created_by?: string | null;
}
export type QuickReplyInput = Pick<QuickReply, 'brand' | 'title' | 'shortcut' | 'body' | 'active'>;

const COLS = 'id,country,brand,title,shortcut,body,active,uses,last_used_at,updated_at,created_by';
// The table is newer than the generated database types.
// eslint-disable-next-line @typescript-eslint/no-explicit-any
const table = () => (supabase() as any).from('quick_replies');

/** All replies of the country (the admin screen); the composer filters active ones by the conversation's brand. */
export async function fetchQuickReplies(country: string): Promise<QuickReply[]> {
  const { data, error } = await table().select(COLS).eq('country', country).order('uses', { ascending: false }).order('title');
  if (error) throw error;
  return (data ?? []) as QuickReply[];
}

export async function saveQuickReply(country: string, input: QuickReplyInput, id?: string | null): Promise<QuickReply> {
  const row = { ...input, title: input.title.trim(), body: input.body.trim(), shortcut: input.shortcut.trim().toLowerCase() };
  const q = id ? table().update(row).eq('id', id) : table().insert({ ...row, country });
  const { data, error } = await q.select(COLS).single();
  if (error) {
    if (error.code === '23505') throw new Error(`Ya existe una respuesta con el atajo /${row.shortcut} para esa marca.`);
    throw error;
  }
  return data as QuickReply;
}

export async function deleteQuickReply(id: string): Promise<void> {
  const { error } = await table().delete().eq('id', id);
  if (error) throw error;
}

/** Counts a use (most used first in the composer). Fire and forget. */
export function markQuickReplyUsed(id: string): void {
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  void (supabase().rpc as any)('quick_reply_used', { p_id: id }).then(() => undefined, () => undefined);
}
