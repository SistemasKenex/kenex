'use client';
import { supabase } from '../supabase/client';
import type { Page } from '../hooks';
import type { KbAsset, KbAudience, KbDocument, KbSearchRow, KbSection, KbSectionStatus, KbSectionVersion, KbStatus } from '../types';

export interface KbDocFilters {
  country: string;
  brand: 'all' | 'cubitt' | 'casio';
  vertical: string | null;
  status: KbStatus | null;
  q: string;
}
export interface DocCursor {
  title: string;
  id: string;
}
const DOC_PAGE = 40;

/** Documents visible for the country: country-specific + global (country null). Brand filter keeps "both brands" docs. */
export async function fetchKbDocuments(f: KbDocFilters, cursor: DocCursor | null): Promise<Page<KbDocument, DocCursor>> {
  // One logic tree: and(or(country), or(brand), or(cursor)) — avoids repeating the `or` query param.
  const parts = [`or(country.eq.${f.country},country.is.null)`];
  if (f.brand !== 'all') parts.push(`or(brand.eq.${f.brand},brand.is.null)`);
  if (cursor) {
    const t = cursor.title.replace(/"/g, '');
    parts.push(`or(title.gt."${t}",and(title.eq."${t}",id.gt.${cursor.id}))`);
  }
  let q = supabase().from('kb_documents').select('*').or(`and(${parts.join(',')})`);
  if (f.vertical) q = q.eq('vertical', f.vertical);
  if (f.status) q = q.eq('status', f.status);
  if (f.q.trim()) q = q.ilike('title', `%${f.q.trim().replace(/[%_,()]/g, ' ')}%`);
  const { data, error } = await q.order('title').order('id').limit(DOC_PAGE);
  if (error) throw error;
  const rows = (data ?? []) as KbDocument[];
  const last = rows[rows.length - 1];
  return { rows, next: rows.length === DOC_PAGE && last ? { title: last.title, id: last.id } : null };
}

export async function fetchKbDocument(id: string): Promise<{ doc: KbDocument; sections: KbSection[]; assets: KbAsset[] }> {
  const sb = supabase();
  const [d, s, a] = await Promise.all([
    sb.from('kb_documents').select('*').eq('id', id).single(),
    sb.from('kb_sections').select('id, document_id, position, key, heading, body_md, tags, audience, status, version, verified_by, verified_at, change_note, updated_at, updated_by').eq('document_id', id).order('position'),
    sb.from('kb_assets').select('*').eq('document_id', id).order('created_at'),
  ]);
  if (d.error) throw d.error;
  if (s.error) throw s.error;
  return { doc: d.data as KbDocument, sections: (s.data ?? []) as KbSection[], assets: a.error ? [] : ((a.data ?? []) as KbAsset[]) };
}

export async function createKbDocument(input: Pick<KbDocument, 'country' | 'brand' | 'vertical' | 'title' | 'slug' | 'description'>, userId: string | null): Promise<KbDocument> {
  const { data, error } = await supabase()
    .from('kb_documents')
    .insert({ ...input, status: 'draft', source_kind: 'manual', updated_by: userId })
    .select('*')
    .single();
  if (error) throw error;
  return data as KbDocument;
}
export async function updateKbDocument(id: string, patch: Partial<Pick<KbDocument, 'title' | 'description' | 'status' | 'vertical' | 'brand' | 'country'>>, userId: string | null): Promise<void> {
  const { error } = await supabase().from('kb_documents').update({ ...patch, updated_by: userId }).eq('id', id);
  if (error) throw error;
}

export interface SectionPatch {
  heading?: string | null;
  body_md?: string;
  tags?: string[];
  audience?: KbAudience;
  status?: KbSectionStatus;
  verified_by?: string | null;
  verified_at?: string | null;
  position?: number;
  change_note?: string | null;
}
/** Saving a section: the DB trigger stores the previous version in kb_section_versions and bumps `version`. */
export async function updateKbSection(id: string, patch: SectionPatch, userId: string | null): Promise<KbSection> {
  const { data, error } = await supabase().from('kb_sections').update({ ...patch, updated_by: userId }).eq('id', id).select('*').single();
  if (error) throw error;
  return data as KbSection;
}
export async function createKbSection(documentId: string, position: number, userId: string | null): Promise<KbSection> {
  const { data, error } = await supabase()
    .from('kb_sections')
    .insert({ document_id: documentId, position, heading: 'Nueva sección', body_md: '', tags: [], audience: 'cliente', status: 'draft', updated_by: userId })
    .select('*')
    .single();
  if (error) throw error;
  return data as KbSection;
}
export async function deleteKbSection(id: string): Promise<void> {
  const { error } = await supabase().from('kb_sections').delete().eq('id', id);
  if (error) throw error;
}
/** Swap positions of two sections (two updates; a dedicated RPC would make it atomic, see CAMBIOS-CONTRATO). */
export async function swapSections(a: KbSection, b: KbSection, userId: string | null): Promise<void> {
  const sb = supabase();
  const r1 = await sb.from('kb_sections').update({ position: b.position, updated_by: userId }).eq('id', a.id);
  if (r1.error) throw r1.error;
  const r2 = await sb.from('kb_sections').update({ position: a.position, updated_by: userId }).eq('id', b.id);
  if (r2.error) throw r2.error;
}

export async function fetchSectionVersions(sectionId: string): Promise<KbSectionVersion[]> {
  const { data, error } = await supabase().from('kb_section_versions').select('*').eq('section_id', sectionId).order('version', { ascending: false }).limit(50);
  if (error) throw error;
  return (data ?? []) as KbSectionVersion[];
}

export async function kbSearch(country: string, brand: string | null, query: string, vertical: string | null, limit = 6): Promise<KbSearchRow[]> {
  const { data, error } = await supabase().rpc('kb_search', { p_country: country, p_brand: brand as string /* null = any brand */, p_query: query, p_vertical: vertical ?? undefined, p_limit: limit });
  if (error) throw error;
  return (data ?? []) as KbSearchRow[];
}

export async function uploadKbAsset(doc: KbDocument, file: File, sectionId: string | null, title: string): Promise<KbAsset> {
  const sb = supabase();
  const kind = file.type.startsWith('video/') ? 'video' : file.type.startsWith('image/') ? 'image' : 'pdf';
  const path = `${doc.country ?? 'all'}/${doc.slug}/${Date.now()}-${file.name.replace(/[^\w.\-]+/g, '_')}`;
  const up = await sb.storage.from('kb-assets').upload(path, file, { contentType: file.type, upsert: false });
  if (up.error) throw up.error;
  const { data, error } = await sb
    .from('kb_assets')
    .insert({ document_id: doc.id, section_id: sectionId, kind, title, storage_path: path, mime: file.type, bytes: file.size })
    .select('*')
    .single();
  if (error) throw error;
  return data as KbAsset;
}
export async function assetUrl(path: string): Promise<string | null> {
  const { data, error } = await supabase().storage.from('kb-assets').createSignedUrl(path, 600);
  if (error) return null;
  return data.signedUrl;
}
/** Removes the row first (so the agent stops offering it), then the file. Storage write: admin/supervisor of the
 *  path's country (0018); files loaded by scripts (cubitt/…) stay service-role only. */
export async function deleteKbAsset(a: Pick<KbAsset, 'id' | 'storage_path'>): Promise<void> {
  const sb = supabase();
  const { error } = await sb.from('kb_assets').delete().eq('id', a.id);
  if (error) throw error;
  const r = await sb.storage.from('kb-assets').remove([a.storage_path]);
  if (r.error) throw r.error;
}
