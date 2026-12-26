'use client';
// «Asignar orden» in the contact card (0453, Gabriel 6-dic): search Odoo (read only) by order number, Cashea number,
// store ticket, phone, cédula/RIF or customer name, and assign the order to this conversation. Only the order is
// assigned (the Odoo customer is not linked to the contact). Nova then knows it without asking the number.
import { useEffect, useRef, useState } from 'react';
import { Icon } from '../Icon';
import { ErrorState, Loading, useToast } from '../ui';
import { useDebounced } from '@/lib/hooks';
import { linkOdooOrder, searchOdooOrders } from '@/lib/data/conversations';
import { errMsg, usd } from '@/lib/format';
import type { CasheaOnlyHit, OdooOrderHit } from '@/lib/types';

export function OrderLinker({ conversationId, linkedRefs, onLinked, startOpen = false }: { conversationId: string; linkedRefs: string[]; onLinked: () => void; startOpen?: boolean }) {
  const toast = useToast();
  const [open, setOpen] = useState(startOpen);
  const [q, setQ] = useState('');
  const dq = useDebounced(q.trim(), 450);
  const [res, setRes] = useState<{ q: string; hits: OdooOrderHit[]; cashea: CasheaOnlyHit | null } | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const inp = useRef<HTMLInputElement>(null);

  useEffect(() => {
    if (open) inp.current?.focus();
  }, [open]);

  useEffect(() => {
    if (!open || dq.length < 3) return;
    let live = true;
    searchOdooOrders(conversationId, dq)
      .then(({ hits, cashea }) => {
        if (!live) return;
        setRes({ q: dq, hits, cashea });
        setErr(null);
      })
      .catch((e) => live && setErr(errMsg(e)));
    return () => {
      live = false;
    };
  }, [conversationId, dq, open]);

  const close = () => {
    setOpen(startOpen); // inside a dialog the search stays open: the X only clears it
    setQ('');
    setRes(null);
    setErr(null);
  };

  const link = async (h: OdooOrderHit) => {
    setBusy(h.ref);
    try {
      await linkOdooOrder(conversationId, h.ref);
      toast(`Orden ${h.ref} asignada a la conversación`);
      close();
      onLinked();
    } catch (e) {
      toast(`No se pudo asignar: ${errMsg(e)}`, 'err');
    } finally {
      setBusy(null);
    }
  };

  if (!open) {
    return (
      <button type="button" className="btn sm" onClick={() => setOpen(true)} style={{ marginTop: 8 }}>
        <Icon name="plus" size="sm" />
        Asignar orden de Odoo
      </button>
    );
  }

  const searching = dq.length >= 3 && res?.q !== dq && !err;
  const hits = res && res.q === dq ? res.hits : [];
  const cashea = res && res.q === dq ? res.cashea : null;
  return (
    <div className="olink">
      <div className="row" style={{ gap: 6 }}>
        <input
          ref={inp}
          className="inp"
          style={{ flex: 1, minWidth: 0 }}
          value={q}
          onChange={(e) => setQ(e.target.value)}
          onKeyDown={(e) => e.key === 'Escape' && !startOpen && close()}
          placeholder="Orden, Cashea, ticket, teléfono, cédula o nombre"
          aria-label="Buscar orden en Odoo"
        />
        <button type="button" className="iconbtn" onClick={close} aria-label="Cancelar">
          <Icon name="x" size="sm" />
        </button>
      </div>
      <div className="faint" style={{ fontSize: 11.5, marginTop: 4 }}>
        Ejemplos: SCU30123, SCA9200, S75151, 254598363 (Cashea), 0414…, V-12345678 o el nombre del cliente.
      </div>
      {dq.length > 0 && dq.length < 3 ? <div className="faint" style={{ fontSize: 12, marginTop: 6 }}>Escribe al menos 3 caracteres.</div> : null}
      {searching ? <Loading inline label="Buscando en Odoo, la tienda en línea y Cashea…" /> : null}
      {err ? <ErrorState compact error={`No se pudo buscar: ${err}`} /> : null}
      {res && res.q === dq && !hits.length && !cashea ? (
        <div className="faint" style={{ fontSize: 12.5, marginTop: 6 }}>Sin órdenes en Odoo, en la tienda en línea ni en Cashea para «{dq}».</div>
      ) : null}
      {cashea ? (
        <div className="olink-cashea" data-testid="cashea-only">
          <div className="row" style={{ gap: 6, flexWrap: 'wrap' }}>
            <b>Cashea {cashea.order}</b>
            {cashea.status ? <span className={`pill ${cashea.status === 'cancelada' ? 'bad' : ''}`}>{cashea.status}</span> : null}
            {cashea.delivery ? <span className="pill">{cashea.delivery}</span> : null}
          </div>
          <div className="faint" style={{ fontSize: 12, marginTop: 2 }}>
            {[cashea.channel, cashea.store, cashea.date ? new Date(cashea.date).toLocaleString('es-VE', { dateStyle: 'medium', timeStyle: 'short' }) : null].filter(Boolean).join(' · ')}
          </div>
          {cashea.products.length ? <div style={{ fontSize: 12.5, marginTop: 4 }}>{cashea.products.join(' · ')}</div> : null}
          {cashea.cancelled ? (
            <div style={{ fontSize: 12.5, marginTop: 4 }} data-testid="cashea-cancelled">
              Anulada{cashea.cancelled.who ? ` por ${cashea.cancelled.who}` : ''}
              {cashea.cancelled.by ? ` (${cashea.cancelled.by})` : ''}
              {cashea.cancelled.at ? ` el ${new Date(cashea.cancelled.at).toLocaleString('es-VE', { dateStyle: 'medium', timeStyle: 'short' })}` : ''}
              {cashea.cancelled.reason ? <> · Motivo: {cashea.cancelled.reason}</> : null}
            </div>
          ) : null}
          <div className="faint" style={{ fontSize: 11.5, marginTop: 6 }}>
            Existe en Cashea pero todavía no está en Odoo, así que no se puede asignar. Nova le da al cliente este mismo estado.
          </div>
        </div>
      ) : null}
      {hits.length ? (
        <ul className="olink-list" aria-label="Órdenes encontradas">
          {hits.map((h) => {
            const already = linkedRefs.includes(h.ref.toUpperCase());
            return (
              <li key={`${h.kind}-${h.odoo_id}`}>
                <div style={{ minWidth: 0, flex: 1 }}>
                  <div className="row" style={{ gap: 6 }}>
                    <b>{h.ref}</b>
                    {h.cashea ? <span className="faint">Cashea {h.cashea}</span> : null}
                    <span className="pill">{h.status}</span>
                  </div>
                  <div className="faint ell" style={{ fontSize: 12 }}>
                    {[h.customer, h.date, h.currency && h.currency !== 'USD' ? `${h.currency} ${h.total.toLocaleString('es-VE')}` : usd(h.total)].filter(Boolean).join(' · ')}
                  </div>
                </div>
                <button type="button" className="btn sm pri" disabled={already || busy !== null} onClick={() => link(h)}>
                  {already ? 'Asignada' : busy === h.ref ? 'Asignando…' : 'Asignar'}
                </button>
              </li>
            );
          })}
        </ul>
      ) : null}
    </div>
  );
}
