// Where the search box of /pedidos looks, and the plain words that say so (PEN-15802). A search stays in the open tab;
// «Todas las etapas» is a choice the advisor makes (or the ⌘K link to one order), so a cancelled order found there is
// never read as part of the tab.
import { fmt } from './format';
import type { OrderStage, OrderStageFilter } from './data/orders';

export type OrderSearchScope = 'tab' | 'all';

/** Stage the server lists: the open tab, or every stage while a search runs with «Todas las etapas». */
export const searchStage = (tab: OrderStageFilter, q: string, scope: OrderSearchScope): OrderStageFilter =>
  q.trim() && scope === 'all' ? 'all' : tab;

const orders = (n: number) => `${fmt(n)} ${n === 1 ? 'pedido' : 'pedidos'}`;

/** Line under the search box. `total` null while the first page loads; a search without matches shows searchEmpty. */
export function searchNote(q: string, scope: OrderSearchScope, tabLabel: string, total: number | null): string {
  const term = `«${q.trim()}»`;
  if (scope === 'all') {
    return total == null
      ? `Buscando ${term} en todas las etapas…`
      : `${orders(total)} ${total === 1 ? 'coincide' : 'coinciden'} con ${term} en todas las etapas, también enviados y cancelados. La columna Etapa dice dónde está cada uno.`;
  }
  return total == null
    ? `Buscando ${term} solo en «${tabLabel}»…`
    : `${orders(total)} de «${tabLabel}» ${total === 1 ? 'coincide' : 'coinciden'} con ${term}.`;
}

/** Button that moves the search to the other place. */
export const searchToggleLabel = (scope: OrderSearchScope, tabLabel: string) =>
  scope === 'all' ? `Buscar solo en «${tabLabel}»` : 'Buscar en todas las etapas';

export function searchEmpty(q: string, scope: OrderSearchScope, tabLabel: string): { title: string; body: string } {
  const term = `«${q.trim()}»`;
  return scope === 'all'
    ? {
        title: `Ningún pedido coincide con ${term} en ninguna etapa`,
        body: 'Prueba con el número de Odoo (S…), el de la tienda (SCU…/SCA…), el de Cashea, la cédula o el teléfono.',
      }
    : {
        title: `Ningún pedido de «${tabLabel}» coincide con ${term}`,
        body: 'Puede estar en otra etapa, por ejemplo ya enviado o cancelado. Búscalo en todas las etapas.',
      };
}

/** A cancelled or returned order found in an all-stages search: shown apart so it is not read as pending. */
export const isClosedInSearch = (stage: OrderStage, scope: OrderSearchScope) =>
  scope === 'all' && (stage === 'cancelled' || stage === 'returned');
