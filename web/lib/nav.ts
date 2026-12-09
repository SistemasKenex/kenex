import type { IconName } from '@/components/Icon';

export type RouteKey = 'inbox' | 'etapas' | 'pedidos' | 'conocimiento' | 'novedades' | 'respuestas' | 'plantillas' | 'campanas' | 'chat-links' | 'agente' | 'catalogo' | 'equipo' | 'encuestas' | 'analitica' | 'usuarios' | 'roles' | 'configuracion';

export interface RouteDef {
  key: RouteKey;
  href: string;
  label: string;
  title: string;
  crumb: string;
  icon: IconName;
  section: 'trabajo' | 'config' | 'admin';
  /** permission module that opens this screen (Roles y permisos, 0477) */
  module: string;
}

export const ROUTES: RouteDef[] = [
  { key: 'inbox', href: '/inbox', label: 'Inbox', title: 'Inbox', crumb: 'Atención', icon: 'inbox', section: 'trabajo', module: 'conversaciones' },
  { key: 'etapas', href: '/etapas', label: 'Etapas', title: 'Etapas', crumb: 'Atención', icon: 'funnel', section: 'trabajo', module: 'etapas' },
  { key: 'pedidos', href: '/pedidos', label: 'Pedidos', title: 'Cola de pedidos', crumb: 'Atención', icon: 'truck', section: 'trabajo', module: 'pedidos' },
  { key: 'conocimiento', href: '/conocimiento', label: 'Conocimiento', title: 'Base de conocimiento', crumb: 'Agente IA', icon: 'book', section: 'config', module: 'conocimiento' },
  { key: 'novedades', href: '/novedades', label: 'Novedades', title: 'Novedades', crumb: 'Agente IA', icon: 'bell', section: 'config', module: 'novedades' },
  { key: 'respuestas', href: '/respuestas', label: 'Respuestas rápidas', title: 'Respuestas rápidas', crumb: 'Atención', icon: 'bolt', section: 'config', module: 'respuestas' },
  { key: 'agente', href: '/agente', label: 'Agente IA', title: 'Agente IA', crumb: 'Configuración', icon: 'spark', section: 'config', module: 'agente' },
  { key: 'catalogo', href: '/catalogo', label: 'Catálogo', title: 'Catálogo Shopify', crumb: 'Comercio', icon: 'bag', section: 'config', module: 'catalogo' },
  { key: 'plantillas', href: '/plantillas', label: 'Plantillas WhatsApp', title: 'Plantillas de WhatsApp', crumb: 'Marketing', icon: 'msg', section: 'config', module: 'plantillas' },
  { key: 'campanas', href: '/campanas', label: 'Campañas', title: 'Campañas de WhatsApp', crumb: 'Marketing', icon: 'send', section: 'config', module: 'campanas' },
  { key: 'chat-links', href: '/chat-links', label: 'Chat links', title: 'Chat links', crumb: 'Captación', icon: 'link', section: 'config', module: 'chat_links' },
  { key: 'equipo', href: '/equipo', label: 'Equipo', title: 'Equipo y round robin', crumb: 'Supervisión', icon: 'users', section: 'admin', module: 'equipo' },
  { key: 'analitica', href: '/analitica', label: 'Analítica', title: 'Analítica', crumb: 'Supervisión', icon: 'chart', section: 'admin', module: 'analitica' },
  { key: 'encuestas', href: '/encuestas', label: 'Encuestas', title: 'Encuestas de satisfacción', crumb: 'Supervisión', icon: 'star', section: 'admin', module: 'encuestas' },
  { key: 'usuarios', href: '/usuarios', label: 'Usuarios', title: 'Usuarios', crumb: 'Administración', icon: 'key', section: 'admin', module: 'usuarios' },
  { key: 'roles', href: '/roles', label: 'Roles y permisos', title: 'Roles y permisos', crumb: 'Administración', icon: 'shield', section: 'admin', module: 'roles' },
  { key: 'configuracion', href: '/configuracion', label: 'Configuración', title: 'Configuración · Conexiones', crumb: 'Administración', icon: 'settings', section: 'admin', module: 'configuracion' },
];

export function routeFor(pathname: string): RouteDef | undefined {
  return ROUTES.find((r) => pathname === r.href || pathname.startsWith(r.href + '/'));
}
/** The menu shows a screen when the role can see its module. The database (RLS) is the real gate. */
export function canAccess(can: (module: string) => boolean, key: RouteKey): boolean {
  const r = ROUTES.find((x) => x.key === key);
  return !!r && can(r.module);
}
export function firstRoute(can: (module: string) => boolean): RouteDef | undefined {
  return ROUTES.find((r) => can(r.module));
}
