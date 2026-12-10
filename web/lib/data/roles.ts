// Roles y permisos (0477): roles editables, catálogo de etiquetas de conversación con color.
import { supabase } from '../supabase/client';
import type { Perms } from '../permissions';

export interface RoleRow {
  id: string;
  key: string | null; // system roles: admin | supervisor | agent | campaigns
  name: string;
  description: string | null;
  permissions: Perms;
  base_role: string;
  is_system: boolean;
  updated_at: string;
  users: number;
}

// eslint-disable-next-line @typescript-eslint/no-explicit-any -- functions newer than the generated types
const rpc = (fn: string, args?: Record<string, unknown>) => (supabase() as any).rpc(fn, args) as Promise<{ data: unknown; error: { message: string } | null }>;

export async function fetchRoles(): Promise<RoleRow[]> {
  const { data, error } = await rpc('roles_list');
  if (error) throw error;
  return (data ?? []) as RoleRow[];
}
export async function saveRole(id: string | null, name: string, description: string, permissions: Perms): Promise<string> {
  const { data, error } = await rpc('role_save', { p_id: id, p_name: name, p_description: description, p_permissions: permissions });
  if (error) throw new Error(error.message);
  return data as string;
}
export async function deleteRole(id: string): Promise<void> {
  const { error } = await rpc('role_delete', { p_id: id });
  if (error) throw new Error(error.message);
}

// ---------- Etiquetas de conversación ----------
export const LABEL_COLORS = ['gray', 'red', 'orange', 'amber', 'green', 'teal', 'blue', 'indigo', 'purple', 'pink'] as const;
export type LabelColor = (typeof LABEL_COLORS)[number];
export const LABEL_COLOR_NAME: Record<LabelColor, string> = {
  gray: 'Gris', red: 'Rojo', orange: 'Naranja', amber: 'Ámbar', green: 'Verde', teal: 'Turquesa', blue: 'Azul', indigo: 'Índigo', purple: 'Morado', pink: 'Rosado',
};
export const AUTO_RULE_LABEL: Record<string, string> = {
  cashea: 'Automática: pedido pagado con Cashea',
  web: 'Automática: pedido de la tienda Shopify (SCU/SCA)',
  odoo: 'Automática: pedido creado en Odoo por un asesor (WhatsApp, corporativo, Mercado Libre)',
  mayor: 'Automática: compra al mayor (más de 20 unidades por producto)',
  servicio: 'Automática: repuestos, ajustes o reparaciones fuera del catálogo (correas, pilas, carcasas)',
};

export interface LabelDef {
  id: string;
  country: string;
  key: string;
  name: string;
  color: LabelColor;
  description: string | null;
  auto_rule: string | null;
  position: number;
  active: boolean;
  /** 0486: people with this label also see the funnel's conversations without a colored label */
  sees_unlabeled: boolean;
}

export async function fetchLabelDefs(country: string): Promise<LabelDef[]> {
  // eslint-disable-next-line @typescript-eslint/no-explicit-any -- table newer than the generated types
  const { data, error } = await (supabase() as any).from('conversation_label_defs').select('*').eq('country', country).order('position').order('name');
  if (error) throw error;
  return (data ?? []) as LabelDef[];
}
export async function saveLabelDef(d: Partial<LabelDef> & { country: string; name: string; color: LabelColor }): Promise<void> {
  // eslint-disable-next-line @typescript-eslint/no-explicit-any -- table newer than the generated types
  const t = (supabase() as any).from('conversation_label_defs');
  const row = { name: d.name.trim(), color: d.color, description: d.description?.trim() || null, active: d.active ?? true, position: d.position ?? 100, sees_unlabeled: d.sees_unlabeled ?? true };
  const { error } = d.id
    ? await t.update(row).eq('id', d.id)
    : await t.insert({ ...row, country: d.country, key: slug(d.name) });
  if (error) throw new Error(error.code === '23505' ? 'Ya existe una etiqueta con ese nombre.' : error.message);
}
export async function deleteLabelDef(id: string): Promise<void> {
  // eslint-disable-next-line @typescript-eslint/no-explicit-any -- table newer than the generated types
  const { error } = await (supabase() as any).from('conversation_label_defs').delete().eq('id', id);
  if (error) throw error;
}
function slug(s: string): string {
  return s.normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '').slice(0, 40) || `etiqueta-${Date.now()}`;
}
