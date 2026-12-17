// Roles y permisos (0477): the matrix module × action of the user's role in the selected country, plus their scope
// (brands, funnels, labels). The database enforces it (RLS + functions); the UI only hides what the role cannot do.
export type PermAction = 'view' | 'create' | 'edit' | 'delete' | 'see_others' | 'assign' | 'close' | 'send' | 'approve' | 'resolve' | 'presence';
export type Perms = Record<string, Partial<Record<PermAction, boolean>>>;

export interface PermModule {
  key: string;
  name: string;
  actions: PermAction[];
  extra?: Record<string, string>;
}

export const ACTION_LABEL: Record<string, string> = { view: 'Ver', create: 'Crear', edit: 'Editar', delete: 'Eliminar' };

/** Same catalog as app.permission_catalog() (0477); the server copy is the one that counts. */
export const PERM_CATALOG: PermModule[] = [
  { key: 'conversaciones', name: 'Conversaciones (Inbox)', actions: ['view', 'create', 'edit', 'delete'], extra: { see_others: 'Ver conversaciones de otros asesores', assign: 'Asignar y reasignar a otros asesores' } },
  { key: 'contactos', name: 'Contactos', actions: ['view', 'edit', 'delete'] },
  { key: 'etapas', name: 'Etapas', actions: ['view', 'edit'], extra: { close: 'Mover a etapas de cierre (ganada, perdida, respondida, resuelta)' } },
  { key: 'etiquetas', name: 'Etiquetas', actions: ['view', 'create', 'edit', 'delete'] },
  { key: 'pedidos', name: 'Pedidos', actions: ['view'], extra: { resolve: 'Sacar de «Falta en Odoo» órdenes canceladas o ya cargadas a mano' } },
  { key: 'almacen', name: 'Solicitudes de almacén', actions: ['view', 'create', 'edit'] },
  { key: 'entregas_locales', name: 'Entregas locales (Recepción)', actions: ['view', 'create', 'edit'] },
  { key: 'analitica_almacen', name: 'Analítica de almacén', actions: ['view'] },
  { key: 'conocimiento', name: 'Base de conocimiento', actions: ['view', 'create', 'edit', 'delete'] },
  { key: 'novedades', name: 'Novedades', actions: ['view', 'create', 'edit', 'delete'] },
  { key: 'respuestas', name: 'Respuestas rápidas', actions: ['view', 'create', 'edit', 'delete'] },
  { key: 'plantillas', name: 'Plantillas de WhatsApp', actions: ['view', 'create', 'edit', 'delete'], extra: { send: 'Enviar plantillas desde el Inbox (ventana de 24 h cerrada)' } },
  { key: 'campanas', name: 'Campañas de WhatsApp', actions: ['view', 'create', 'edit', 'delete'], extra: { approve: 'Aprobar campañas de otras personas' } },
  { key: 'agente', name: 'Agente IA', actions: ['view', 'edit'] },
  { key: 'catalogo', name: 'Catálogo', actions: ['view'] },
  { key: 'chat_links', name: 'Chat links', actions: ['view', 'create', 'edit', 'delete'] },
  { key: 'equipo', name: 'Reparto (equipo, colas y horarios)', actions: ['view', 'edit'], extra: { presence: 'Conectar y desconectar a otros asesores' } },
  { key: 'analitica', name: 'Analítica', actions: ['view'] },
  { key: 'encuestas', name: 'Encuestas', actions: ['view'] },
  { key: 'alertas', name: 'Alertas del vigilante', actions: ['view', 'edit'] },
  { key: 'usuarios', name: 'Usuarios', actions: ['view', 'create', 'edit', 'delete'] },
  { key: 'roles', name: 'Roles y permisos', actions: ['view', 'create', 'edit', 'delete'] },
  { key: 'configuracion', name: 'Configuración y conexiones', actions: ['view', 'edit'] },
];

export function allPerms(): Perms {
  const p: Perms = {};
  for (const m of PERM_CATALOG) {
    p[m.key] = {};
    for (const a of [...m.actions, ...Object.keys(m.extra ?? {})]) p[m.key][a as PermAction] = true;
  }
  return p;
}

export function permCount(p: Perms): number {
  return Object.values(p ?? {}).reduce((n, acts) => n + Object.values(acts ?? {}).filter(Boolean).length, 0);
}
