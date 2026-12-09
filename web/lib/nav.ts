import type { IconName } from '@/components/Icon';
import type { Role } from './types';

export type RouteKey = 'inbox' | 'etapas' | 'pedidos' | 'conocimiento' | 'novedades' | 'respuestas' | 'chat-links' | 'agente' | 'catalogo' | 'equipo' | 'encuestas' | 'analitica' | 'usuarios' | 'configuracion';

export interface RouteDef {
  key: RouteKey;
  href: string;
  label: string;
  title: string;
  crumb: string;
  icon: IconName;
  section: 'trabajo' | 'config' | 'admin';
}

export const ROUTES: RouteDef[] = [
  { key: 'inbox', href: '/inbox', label: 'Inbox', title: 'Inbox', crumb: 'Atención', icon: 'inbox', section: 'trabajo' },
  { key: 'etapas', href: '/etapas', label: 'Etapas', title: 'Etapas', crumb: 'Atención', icon: 'funnel', section: 'trabajo' },
  { key: 'pedidos', href: '/pedidos', label: 'Pedidos', title: 'Cola de pedidos', crumb: 'Atención', icon: 'truck', section: 'trabajo' },
  { key: 'conocimiento', href: '/conocimiento', label: 'Conocimiento', title: 'Base de conocimiento', crumb: 'Agente IA', icon: 'book', section: 'config' },
  { key: 'novedades', href: '/novedades', label: 'Novedades', title: 'Novedades', crumb: 'Agente IA', icon: 'bell', section: 'config' },
  { key: 'respuestas', href: '/respuestas', label: 'Respuestas rápidas', title: 'Respuestas rápidas', crumb: 'Atención', icon: 'bolt', section: 'config' },
  { key: 'agente', href: '/agente', label: 'Agente IA', title: 'Agente IA', crumb: 'Configuración', icon: 'spark', section: 'config' },
  { key: 'catalogo', href: '/catalogo', label: 'Catálogo', title: 'Catálogo Shopify', crumb: 'Comercio', icon: 'bag', section: 'config' },
  { key: 'chat-links', href: '/chat-links', label: 'Chat links', title: 'Chat links', crumb: 'Captación', icon: 'link', section: 'config' },
  { key: 'equipo', href: '/equipo', label: 'Equipo', title: 'Equipo y round robin', crumb: 'Supervisión', icon: 'users', section: 'admin' },
  { key: 'analitica', href: '/analitica', label: 'Analítica', title: 'Analítica', crumb: 'Supervisión', icon: 'chart', section: 'admin' },
  { key: 'encuestas', href: '/encuestas', label: 'Encuestas', title: 'Encuestas de satisfacción', crumb: 'Supervisión', icon: 'star', section: 'admin' },
  { key: 'usuarios', href: '/usuarios', label: 'Usuarios y roles', title: 'Usuarios y roles', crumb: 'Administración', icon: 'key', section: 'admin' },
  { key: 'configuracion', href: '/configuracion', label: 'Configuración', title: 'Configuración · Conexiones', crumb: 'Administración', icon: 'settings', section: 'admin' },
];

/** What each role sees in the menu. The database (RLS) is the real gate; this only hides screens. */
export const ACCESS: Record<Role, RouteKey[]> = {
  agent: ['inbox', 'etapas', 'pedidos', 'conocimiento', 'novedades'],
  supervisor: ['inbox', 'etapas', 'pedidos', 'conocimiento', 'novedades', 'respuestas', 'agente', 'catalogo', 'chat-links', 'equipo', 'analitica', 'encuestas'],
  admin: ['inbox', 'etapas', 'pedidos', 'conocimiento', 'novedades', 'respuestas', 'agente', 'catalogo', 'chat-links', 'equipo', 'analitica', 'encuestas', 'usuarios', 'configuracion'],
  campaigns: ['catalogo', 'novedades'],
};

export function routeFor(pathname: string): RouteDef | undefined {
  return ROUTES.find((r) => pathname === r.href || pathname.startsWith(r.href + '/'));
}
export function canAccess(role: Role | null, key: RouteKey): boolean {
  return !!role && ACCESS[role].includes(key);
}
/** Only admin and supervisor edit the knowledge base, stage names and chat links. */
export function canEdit(role: Role | null): boolean {
  return role === 'admin' || role === 'supervisor';
}
