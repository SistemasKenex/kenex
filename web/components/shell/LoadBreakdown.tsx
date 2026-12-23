'use client';
// What an advisor has open (0508): in alert / waiting / up to date, and by sales channel and funnel, so a supervisor sees
// at a glance where someone is falling behind. Used in Reparto (page) and in the top-bar Reparto popup.
import { fmt } from '@/lib/format';
import { VERTICAL_SHORT } from '@/lib/labels';
import type { TeamBreakdown } from '@/lib/data/admin';

const CANAL: Record<string, string> = { cashea: 'Cashea', web: 'Shopify', odoo: 'Odoo', sin: 'Sin canal' };
const ORDER_CANAL = ['cashea', 'web', 'odoo', 'sin'];
const ORDER_EMB = ['ventas', 'pedidos', 'garantias', 'garantias_mayor', 'info', 'sin'];

function Chips({ data, order, label }: { data: TeamBreakdown['canal']; order: string[]; label: (k: string) => string }) {
  const keys = Object.keys(data).sort((a, b) => order.indexOf(a) - order.indexOf(b));
  return (
    <>
      {keys.map((k) => (
        <span key={k} className={`pill ${data[k].alerta ? 'bad' : 'line'}`} style={{ fontSize: 10.5, padding: '0 6px' }} title={`${label(k)}: ${data[k].n} abiertas, ${data[k].alerta} en alerta`}>
          {label(k)} {fmt(data[k].n)}
          {data[k].alerta ? ` · ${fmt(data[k].alerta)}⚠` : ''}
        </span>
      ))}
    </>
  );
}

export function LoadBreakdown({ b, compact }: { b: TeamBreakdown | undefined; compact?: boolean }) {
  if (!b || !b.total) return compact ? null : <span className="faint" style={{ fontSize: 11 }}>Sin conversaciones abiertas</span>;
  return (
    <div style={{ display: 'grid', gap: 3, marginTop: 3 }}>
      <div style={{ fontSize: 11.5 }}>
        <b style={{ color: b.alerta ? 'var(--bad)' : 'var(--ok)' }}>{fmt(b.alerta)} en alerta</b>
        <span className="faint"> · {fmt(b.espera)} esperan respuesta · {fmt(b.al_dia)} al día</span>
      </div>
      <div className="row" style={{ gap: 3, flexWrap: 'wrap' }}>
        <Chips data={b.canal} order={ORDER_CANAL} label={(k) => CANAL[k] ?? k} />
        <Chips data={b.embudo} order={ORDER_EMB} label={(k) => (VERTICAL_SHORT as Record<string, string>)[k] ?? 'Sin embudo'} />
      </div>
    </div>
  );
}
