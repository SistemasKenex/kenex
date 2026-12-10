'use client';
import { useRouter } from 'next/navigation';
import { useEffect, useMemo, useRef, useState } from 'react';
import { Icon, type IconName } from '../Icon';
import { useSession } from '@/lib/session';
import { useDebounced } from '@/lib/hooks';
import { globalSearch } from '@/lib/data/admin';
import { PREVIEW_WITHOUT_SUPABASE } from '@/lib/env';
import { errMsg, shortTime } from '@/lib/format';
import { kbSearch } from '@/lib/data/kb';
import { CHANNEL_LABEL, STATUS_LABEL, VERTICAL_LABEL } from '@/lib/labels';
import type { SearchResult, KbSearchRow } from '@/lib/types';
import type { ReactNode } from 'react';

type Kind = 'order' | 'contact' | 'conversation' | 'message' | 'product' | 'kb';
interface Row {
  kind: Kind;
  id: string;
  title: ReactNode;
  subtitle: ReactNode;
  when: string | null;
  href: string;
}

const GROUPS: [Kind, string, IconName][] = [
  ['order', 'Pedidos', 'truck'],
  ['contact', 'Contactos', 'user'],
  ['conversation', 'Conversaciones', 'msg'],
  ['message', 'Mensajes y transcripciones', 'note'],
  ['product', 'Productos', 'bag'],
  ['kb', 'Base de conocimiento', 'book'],
];

/** Snippets come marked with [[ ]]: rendered as <mark> without injecting HTML. */
function marked(snippet: string | null): ReactNode {
  if (!snippet) return null;
  return snippet.split(/(\[\[.*?\]\])/g).map((part, i) => (part.startsWith('[[') && part.endsWith(']]') ? <mark key={i}>{part.slice(2, -2)}</mark> : part));
}

const ORDER_STAGE: Record<string, string> = {
  missing: 'Falta en Odoo',
  draft: 'Por confirmar',
  confirmed: 'Sin despacho',
  preparing: 'En preparación',
  shipped: 'Enviado',
  delivered: 'Entregado',
  returned: 'Devuelto',
  cancelled: 'Cancelado',
};
const ORDER_MATCH: Record<string, string> = { pedido: 'por número', producto: 'por producto', cashea: 'por Cashea', guia: 'por guía', cedula: 'por cédula', telefono: 'por teléfono', correo: 'por correo', nombre: 'por nombre' };

/** `can` decides where a result may lead: a row must never open a module the user cannot see (PEN-15673). */
function toRows(r: SearchResult, kb: KbSearchRow[], can: (module: string) => boolean): Row[] {
  const out: Row[] = [];
  for (const o of r.orders) {
    const ref = o.odoo_name ?? o.client_ref ?? (o.cashea_order_id != null ? String(o.cashea_order_id) : o.key);
    const guide = o.mrw_number ?? o.tracking_code;
    out.push({
      kind: 'order',
      id: o.key,
      title: `${ref}${o.client_ref && o.odoo_name ? ` · ${o.client_ref}` : ''} · ${o.customer_name ?? 'Sin nombre'}`,
      subtitle: [ORDER_STAGE[o.stage] ?? o.stage, o.brand, o.cashea_order_id != null ? `Cashea ${o.cashea_order_id}` : null, guide ? `Guía ${guide}` : null, o.phone_e164, ORDER_MATCH[o.matched_by]].filter(Boolean).join(' · '),
      when: o.ordered_at,
      href: `/pedidos?q=${encodeURIComponent(ref)}`,
    });
  }
  for (const c of r.contacts)
    out.push({ kind: 'contact', id: c.id, title: c.name ?? c.phone_e164 ?? 'Sin nombre', subtitle: [c.phone_e164, c.email].filter(Boolean).join(' · '), when: c.last_message_at, href: `/inbox?q=${encodeURIComponent(c.phone_e164 ?? c.name ?? '')}` });
  for (const c of r.conversations)
    out.push({
      kind: 'conversation',
      id: c.id,
      title: `#${c.number} · ${c.contact_name ?? c.contact_phone ?? 'Sin nombre'}`,
      subtitle: [CHANNEL_LABEL[c.channel_kind] ?? c.channel_kind, c.vertical ? VERTICAL_LABEL[c.vertical] : null, STATUS_LABEL[c.status] ?? c.status, c.order_refs?.length ? c.order_refs.join(', ') : null].filter(Boolean).join(' · '),
      when: c.last_message_at,
      href: `/inbox?c=${encodeURIComponent(c.id)}`,
    });
  for (const m of r.messages)
    out.push({ kind: 'message', id: m.id, title: <>#{m.conversation_number} · {m.author_type === 'contact' ? 'Cliente' : m.author_type === 'ai' ? 'IA' : m.is_private ? 'Nota' : 'Asesor'}</>, subtitle: marked(m.snippet), when: m.created_at, href: `/inbox?c=${encodeURIComponent(m.conversation_id)}` });
  // a product opens the Catálogo; without it, the orders that ask for it (Pedidos searches by product too)
  const productHref = can('catalogo') ? (t: string) => `/catalogo?q=${encodeURIComponent(t)}` : can('pedidos') ? (t: string) => `/pedidos?q=${encodeURIComponent(t)}` : null;
  if (productHref)
    for (const p of r.products)
      out.push({
        kind: 'product',
        id: p.id,
        title: p.title,
        subtitle: can('catalogo') ? [p.brand, p.family_code, p.vendor].filter(Boolean).join(' · ') : 'Ver los pedidos que incluyen este producto',
        when: null,
        href: productHref(p.title),
      });
  if (can('conocimiento'))
    for (const k of kb)
    out.push({ kind: 'kb', id: k.id, title: k.heading ?? k.document_title, subtitle: k.document_title, when: null, href: `/conocimiento?doc=${encodeURIComponent(k.document_id)}&sec=${encodeURIComponent(k.id)}` });
  return out;
}

/** ⌘K global search over RPC `search` (permissions applied in the database). */
export function CommandK({ onClose }: { onClose: () => void }) {
  const s = useSession();
  const can = s.can;
  const router = useRouter();
  const [q, setQ] = useState('');
  const dq = useDebounced(q, 220);
  const [rows, setRows] = useState<Row[]>([]);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [sel, setSel] = useState(0);
  const input = useRef<HTMLInputElement>(null);

  useEffect(() => input.current?.focus(), []);
  useEffect(() => {
    const term = dq.trim();
    if (term.length < 2 || PREVIEW_WITHOUT_SUPABASE) {
      // eslint-disable-next-line react-hooks/set-state-in-effect -- clear results for short queries
      setRows([]);
      setError(null);
      return;
    }
    let live = true;
    setLoading(true);
    Promise.all([globalSearch(s.country, term, 6), kbSearch(s.country, s.brand === 'all' ? null : s.brand, term, null, 4).catch(() => [] as KbSearchRow[])])
      .then(([r, kb]) => live && (setRows(toRows(r, kb, (m) => can(m))), setSel(0), setError(null)))
      .catch((e) => live && setError(errMsg(e)))
      .finally(() => live && setLoading(false));
    return () => {
      live = false;
    };
  }, [dq, s.country, s.brand, can]);

  const flat = useMemo(() => {
    const out: Row[] = [];
    for (const [k] of GROUPS) out.push(...rows.filter((r) => r.kind === k));
    return out;
  }, [rows]);

  const go = (r: Row | undefined) => {
    if (!r) return;
    onClose();
    router.push(r.href);
  };

  return (
    <div className="scrim" onMouseDown={(e) => e.target === e.currentTarget && onClose()}>
      <div className="cmdk" role="dialog" aria-modal="true" aria-label="Búsqueda global">
        <div className="qi">
          <Icon name="search" size="lg" />
          <input
            ref={input}
            value={q}
            onChange={(e) => setQ(e.target.value)}
            placeholder="Pedido (S…, SCU…), Cashea, guía MRW, cédula, WhatsApp, nombre, #conversación, producto o texto…"
            aria-label="Buscar"
            onKeyDown={(e) => {
              if (e.key === 'Escape') onClose();
              else if (e.key === 'ArrowDown') {
                e.preventDefault();
                setSel((i) => Math.min(flat.length - 1, i + 1));
              } else if (e.key === 'ArrowUp') {
                e.preventDefault();
                setSel((i) => Math.max(0, i - 1));
              } else if (e.key === 'Enter') go(flat[sel]);
            }}
          />
          {loading ? <span className="spinner" aria-label="Buscando" /> : null}
          <kbd>Esc</kbd>
          <button type="button" className="iconbtn cmdk-x" onClick={onClose} aria-label="Cerrar búsqueda">
            <Icon name="x" />
          </button>
        </div>
        <div className="res">
          {error ? <div className="hint" style={{ color: 'var(--bad)' }}>No se pudo buscar: {error}</div> : null}
          {!error && q.trim().length < 2 ? (
            <div className="hint">
              Escribe al menos 2 caracteres. Busca por teléfono (<code>0424…</code> o <code>+58…</code>), pedido (<code>SCU30598</code>, <code>S75302</code>), guía,
              nombre o cualquier frase de un mensaje o transcripción. Solo ves lo que tu rol permite.
            </div>
          ) : null}
          {!error && q.trim().length >= 2 && !loading && !flat.length ? (
            <div className="hint">{PREVIEW_WITHOUT_SUPABASE ? 'Vista previa sin Supabase: no hay datos para buscar.' : `Sin resultados para «${q.trim()}».`}</div>
          ) : null}
          {GROUPS.map(([k, label, icon]) => {
            const list = flat.filter((r) => r.kind === k);
            if (!list.length) return null;
            return (
              <div key={k}>
                <div className="grp">
                  <span>{label}</span>
                  <span>{list.length}</span>
                </div>
                {list.map((r) => {
                  const i = flat.indexOf(r);
                  return (
                    <button key={`${r.kind}-${r.id}`} className={`r ${i === sel ? 'sel' : ''}`} onMouseEnter={() => setSel(i)} onClick={() => go(r)}>
                      <span className="ri">
                        <Icon name={icon} size="sm" />
                      </span>
                      <span style={{ minWidth: 0 }}>
                        <span className="rt" style={{ display: 'block' }}>
                          {r.title}
                        </span>
                        {r.subtitle ? (
                          <span className="rs" style={{ display: 'block' }}>
                            {r.subtitle}
                          </span>
                        ) : null}
                      </span>
                      <span className="rm">{r.when ? shortTime(r.when) : ''}</span>
                    </button>
                  );
                })}
              </div>
            );
          })}
        </div>
        <div className="foot">
          <span>
            <kbd>↑</kbd>
            <kbd>↓</kbd> navegar
          </span>
          <span>
            <kbd>Enter</kbd> abrir
          </span>
          <span style={{ marginLeft: 'auto' }}>Búsqueda sin tildes · {s.country}</span>
        </div>
      </div>
    </div>
  );
}
