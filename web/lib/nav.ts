import type { IconName } from '@/components/Icon';

export type RouteKey = 'inbox' | 'etapas' | 'pedidos' | 'almacen' | 'entrega-local' | 'analitica-almacen' | 'conocimiento' | 'novedades' | 'respuestas' | 'plantillas' | 'campanas' | 'chat-links' | 'agente' | 'catalogo' | 'equipo' | 'encuestas' | 'analitica' | 'usuarios' | 'roles' | 'configuracion';

/** Menu sections (Gabriel, 9-dic; Almacén propia, 10-dic): each one folds and unfolds. */
export type NavSection = 'atencion' | 'almacen' | 'marketing' | 'agente' | 'supervision' | 'admin';
export const NAV_SECTIONS: { key: NavSection; label: string }[] = [
  { key: 'atencion', label: 'Atención' },
  { key: 'almacen', label: 'Almacén' },
  { key: 'marketing', label: 'WhatsApp y marketing' },
  { key: 'agente', label: 'Agente IA y catálogo' },
  { key: 'supervision', label: 'Supervisión' },
  { key: 'admin', label: 'Administración' },
];

export interface RouteDef {
  key: RouteKey;
  href: string;
  label: string;
  title: string;
  crumb: string;
  icon: IconName;
  section: NavSection;
  /** permission module that opens this screen (Roles y permisos, 0477) */
  module: string;
}

export const ROUTES: RouteDef[] = [
  { key: 'inbox', href: '/inbox', label: 'Inbox', title: 'Inbox', crumb: 'Atención', icon: 'inbox', section: 'atencion', module: 'conversaciones' },
  { key: 'etapas', href: '/etapas', label: 'Etapas', title: 'Etapas', crumb: 'Atención', icon: 'funnel', section: 'atencion', module: 'etapas' },
  { key: 'respuestas', href: '/respuestas', label: 'Respuestas rápidas', title: 'Respuestas rápidas', crumb: 'Atención', icon: 'bolt', section: 'atencion', module: 'respuestas' },
  { key: 'pedidos', href: '/pedidos', label: 'Pedidos', title: 'Cola de pedidos', crumb: 'Almacén', icon: 'truck', section: 'almacen', module: 'pedidos' },
  { key: 'almacen', href: '/almacen', label: 'Solicitudes', title: 'Solicitudes de almacén', crumb: 'Almacén', icon: 'list', section: 'almacen', module: 'almacen' },
  { key: 'entrega-local', href: '/entrega-local', label: 'Entrega local', title: 'Solicitud de entrega local', crumb: 'Almacén', icon: 'pin', section: 'almacen', module: 'entregas_locales' },
  { key: 'analitica-almacen', href: '/analitica-almacen', label: 'Analítica almacén', title: 'Analítica de Almacén (ONLINE)', crumb: 'Almacén', icon: 'chart', section: 'almacen', module: 'analitica_almacen' },
  { key: 'plantillas', href: '/plantillas', label: 'Plantillas WhatsApp', title: 'Plantillas de WhatsApp', crumb: 'Marketing', icon: 'msg', section: 'marketing', module: 'plantillas' },
  { key: 'campanas', href: '/campanas', label: 'Campañas', title: 'Campañas de WhatsApp', crumb: 'Marketing', icon: 'send', section: 'marketing', module: 'campanas' },
  { key: 'chat-links', href: '/chat-links', label: 'Chat links', title: 'Chat links', crumb: 'Captación', icon: 'link', section: 'marketing', module: 'chat_links' },
  { key: 'agente', href: '/agente', label: 'Agente IA', title: 'Agente IA', crumb: 'Configuración', icon: 'spark', section: 'agente', module: 'agente' },
  { key: 'conocimiento', href: '/conocimiento', label: 'Conocimiento', title: 'Base de conocimiento', crumb: 'Agente IA', icon: 'book', section: 'agente', module: 'conocimiento' },
  { key: 'novedades', href: '/novedades', label: 'Novedades', title: 'Novedades', crumb: 'Agente IA', icon: 'bell', section: 'agente', module: 'novedades' },
  { key: 'catalogo', href: '/catalogo', label: 'Catálogo', title: 'Catálogo Shopify', crumb: 'Comercio', icon: 'bag', section: 'agente', module: 'catalogo' },
  { key: 'equipo', href: '/equipo', label: 'Reparto', title: 'Reparto de conversaciones', crumb: 'Supervisión', icon: 'users', section: 'supervision', module: 'equipo' },
  { key: 'analitica', href: '/analitica', label: 'Analítica', title: 'Analítica', crumb: 'Supervisión', icon: 'chart', section: 'supervision', module: 'analitica' },
  { key: 'encuestas', href: '/encuestas', label: 'Encuestas', title: 'Encuestas de satisfacción', crumb: 'Supervisión', icon: 'star', section: 'supervision', module: 'encuestas' },
  { key: 'usuarios', href: '/usuarios', label: 'Usuarios', title: 'Usuarios', crumb: 'Administración', icon: 'key', section: 'admin', module: 'usuarios' },
  { key: 'roles', href: '/roles', label: 'Roles y permisos', title: 'Roles y permisos', crumb: 'Administración', icon: 'shield', section: 'admin', module: 'roles' },
  { key: 'configuracion', href: '/configuracion', label: 'Configuración', title: 'Configuración', crumb: 'Administración', icon: 'settings', section: 'admin', module: 'configuracion' },
];

/** Screens fed by Odoo or Shopify, and the countries connected to them (0616: Panama opened before its Odoo). */
const NEEDS: Partial<Record<RouteKey, 'Odoo' | 'Shopify'>> = { pedidos: 'Odoo', 'analitica-almacen': 'Odoo', catalogo: 'Shopify' };
const COMMERCE_COUNTRIES = ['VE'];
/** The system this screen still misses in that country, or null when it works. */
export function missingSource(key: RouteKey, country: string): 'Odoo' | 'Shopify' | null {
  return COMMERCE_COUNTRIES.includes(country) ? null : (NEEDS[key] ?? null);
}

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
