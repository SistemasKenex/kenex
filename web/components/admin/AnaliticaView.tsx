'use client';
// Analítica (Gabriel, 6-dic-2026): the whole operation in one screen. What comes in, what Nova resolves alone, what goes
// to people and how fast they answer, what each advisor handles, sales (funnel, purchase links, won, orders and their
// amounts), after-sales and warranties, surveys, and the top 10 of what customers ask and what Nova offers. Every
// indicator compares against the previous period of the same length.
// Data: one RPC, admin_analytics (0454): days cut in the country's timezone, `test` conversations excluded, brand scope
// of the user respected, admin and supervision only.
import { useMemo, useState } from 'react';
import { Icon } from '../Icon';
import { Empty, ErrorState, Loading } from '../ui';
import { useSession } from '@/lib/session';
import { useAsync } from '@/lib/hooks';
import { fetchAnalytics } from '@/lib/data/admin';
import { fmt, usd } from '@/lib/format';
import { AI_OUTCOME_LABEL, brandLabel, CHANNEL_LABEL, handoffReasonLabel, VERTICAL_SHORT } from '@/lib/labels';
import type { AiOutcome, Analytics, AnalyticsAdvisor, AnalyticsKN, ChannelKind, Vertical } from '@/lib/types';

// ───────────────────────── period ─────────────────────────
type PeriodKey = 'hoy' | '7' | '30' | '90' | 'mes' | 'mes_ant' | 'custom';
const PERIODS: { key: PeriodKey; label: string }[] = [
  { key: 'hoy', label: 'Hoy' },
  { key: '7', label: '7 días' },
  { key: '30', label: '30 días' },
  { key: 'mes', label: 'Este mes' },
  { key: 'mes_ant', label: 'Mes anterior' },
  { key: '90', label: '90 días' },
  { key: 'custom', label: 'Fechas' },
];
const iso = (d: Date) => d.toISOString().slice(0, 10);
/** Today in the country's timezone, as YYYY-MM-DD. */
function todayIn(tz: string): string {
  return new Intl.DateTimeFormat('en-CA', {
    timeZone: tz,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).format(new Date());
}
function addDays(day: string, n: number): string {
  const d = new Date(day + 'T12:00:00Z');
  d.setUTCDate(d.getUTCDate() + n);
  return iso(d);
}
function rangeFor(key: PeriodKey, today: string, custom: { from: string; to: string }): { from: string; to: string } {
  const [y, m] = today.split('-').map(Number);
  switch (key) {
    case 'hoy':
      return { from: today, to: today };
    case '7':
      return { from: addDays(today, -6), to: today };
    case '30':
      return { from: addDays(today, -29), to: today };
    case '90':
      return { from: addDays(today, -89), to: today };
    case 'mes':
      return { from: `${today.slice(0, 7)}-01`, to: today };
    case 'mes_ant': {
      const first = new Date(Date.UTC(y, m - 2, 1));
      const last = new Date(Date.UTC(y, m - 1, 0));
      return { from: iso(first), to: iso(last) };
    }
    default:
      return custom.from && custom.to ? custom : { from: addDays(today, -6), to: today };
  }
}
const dayLabel = (d: string) => {
  const [, m, dd] = d.split('-').map(Number);
  return `${dd}/${m}`;
};

// ───────────────────────── formatting ─────────────────────────
/** Seconds → "45 s", "23 min", "3,4 h", "2,1 d". */
function dur(s: number | null | undefined): string {
  if (s == null || !Number.isFinite(Number(s))) return '—';
  const v = Number(s);
  if (v < 60) return `${fmt(v, 0)} s`;
  if (v < 3600) return `${fmt(v / 60, 0)} min`;
  if (v < 86400) return `${fmt(v / 3600, 1)} h`;
  return `${fmt(v / 86400, 1)} d`;
}
const money = (n: number | null | undefined) => (n == null ? '—' : usd(Number(n), Math.abs(Number(n)) < 10 && Number(n) % 1 !== 0 ? 2 : 0));
const aiMoney = (n: number | null | undefined) => (n == null ? '—' : usd(Number(n), Math.abs(Number(n)) < 1 ? 4 : 2));
const pct = (a: number, b: number) => (b > 0 ? (a / b) * 100 : null);
const pctTxt = (v: number | null, d = 0) => (v == null ? '—' : `${fmt(v, d)} %`);
const score = (v: number | null | undefined) => (v == null ? '—' : fmt(Number(v), 1));

const INTENT_LABEL: Record<string, string> = {
  'ventas.recomendacion': 'Recomendación de producto',
  'ventas.precio': 'Precio',
  'ventas.disponibilidad': 'Disponibilidad',
  'ventas.compatibilidad': 'Compatibilidad',
  'ventas.metodos_pago': 'Métodos de pago',
  'pedido.estado': 'Estado del pedido',
  'pedido.factura': 'Factura del pedido',
  'pedido.cambio': 'Cambio o cancelación',
  'garantia.requisitos': 'Requisitos de garantía',
  'garantia.estado': 'Estado de la garantía',
  'garantia.reclamo': 'Reclamo de garantía',
  'info.tiendas': 'Tiendas',
  'info.horarios': 'Horarios',
  'info.envios': 'Envíos',
  'info.general': 'Información general',
  otro: 'Otro o sin clasificar',
};
const intentLabel = (k: string) => INTENT_LABEL[k] ?? k.replace(/[._]/g, ' ');
const verticalLabel = (k: string) => (k === 'sin_tema' ? 'Sin tema aún' : (VERTICAL_SHORT[k as Vertical] ?? k));
const channelLabel = (k: string) => CHANNEL_LABEL[k as ChannelKind] ?? k;
const DOW = ['Lun', 'Mar', 'Mié', 'Jue', 'Vie', 'Sáb', 'Dom'];

// ───────────────────────── tabs ─────────────────────────
type Tab = 'resumen' | 'ia' | 'asesores' | 'tiempos' | 'ventas' | 'postventa' | 'satisfaccion' | 'temas';
const TABS: { key: Tab; label: string }[] = [
  { key: 'resumen', label: 'Resumen' },
  { key: 'ia', label: 'Agente IA' },
  { key: 'asesores', label: 'Asesores' },
  { key: 'tiempos', label: 'Tiempos' },
  { key: 'ventas', label: 'Ventas' },
  { key: 'postventa', label: 'Postventa y garantías' },
  { key: 'satisfaccion', label: 'Satisfacción' },
  { key: 'temas', label: 'Temas y productos' },
];

export function AnaliticaView() {
  const s = useSession();
  const tz = s.allCountries.find((c) => c.code === s.country)?.timezone ?? 'America/Caracas';
  const today = todayIn(tz);
  const [period, setPeriod] = useState<PeriodKey>('7');
  const [custom, setCustom] = useState<{ from: string; to: string }>({
    from: addDays(today, -13),
    to: today,
  });
  const [tab, setTab] = useState<Tab>('resumen');
  const r = rangeFor(period, today, custom);
  const q = useAsync(() => fetchAnalytics(s.country, s.brand, r.from, r.to), [s.country, s.brand, r.from, r.to], null, s.canSupervise);
  const a = q.data;

  return (
    <div className="page an">
      <div className="ph-title">
        <div>
          <h2>Analítica</h2>
          <p>
            Todo lo que entra, lo que resuelve {s.brand === 'all' ? 'Nova' : `Nova en ${brandLabel(s.brand)}`}, lo que pasa a los asesores, los tiempos, las ventas y lo que más preguntan los clientes.
            Cada indicador se compara con el periodo anterior de la misma duración.
          </p>
        </div>
        <button className="iconbtn" onClick={q.reload} aria-label="Actualizar analítica">
          <Icon name="refresh" size="sm" />
        </button>
      </div>

      <div className="an-bar">
        <div className="seg" role="group" aria-label="Periodo">
          {PERIODS.map((x) => (
            <button key={x.key} aria-pressed={period === x.key} onClick={() => setPeriod(x.key)}>
              {x.label}
            </button>
          ))}
        </div>
        {period === 'custom' ? (
          <span className="row" style={{ gap: 6 }}>
            <input
              className="inp"
              type="date"
              aria-label="Desde"
              value={custom.from}
              max={custom.to || today}
              onChange={(e) => setCustom((c) => ({ ...c, from: e.target.value }))}
              style={{ height: 30, width: 150 }}
            />
            <span className="faint">a</span>
            <input
              className="inp"
              type="date"
              aria-label="Hasta"
              value={custom.to}
              min={custom.from}
              max={today}
              onChange={(e) => setCustom((c) => ({ ...c, to: e.target.value }))}
              style={{ height: 30, width: 150 }}
            />
          </span>
        ) : null}
        {a ? (
          <span className="faint" style={{ fontSize: 12 }}>
            {a.from === a.to ? dayLabel(a.from) : `Del ${dayLabel(a.from)} al ${dayLabel(a.to)}`} · {a.days_n} {a.days_n === 1 ? 'día' : 'días'} · hora de{' '}
            {a.tz.replace('America/', '').replace('_', ' ')} · sin conversaciones de prueba
            {a.prev.convs === 0 && a.prev.inbound === 0 ? ' · sin datos del periodo anterior para comparar' : ''}
          </span>
        ) : null}
      </div>

      <div className="an-tabs" role="tablist" aria-label="Secciones de la analítica">
        {TABS.map((t) => (
          <button key={t.key} role="tab" aria-selected={tab === t.key} className={tab === t.key ? 'on' : ''} onClick={() => setTab(t.key)}>
            {t.label}
          </button>
        ))}
      </div>

      {!s.canSupervise ? <Empty icon="chart" title="Solo admin y supervisión ven la analítica" /> : null}
      {q.error ? <ErrorState error={`No se pudo calcular la analítica: ${q.error}`} onRetry={q.reload} /> : null}
      {q.loading && !a ? <Loading /> : null}
      {a ? (
        <div className={q.loading ? 'an-body busy' : 'an-body'}>
          {tab === 'resumen' ? <Resumen a={a} /> : null}
          {tab === 'ia' ? <AgenteIA a={a} /> : null}
          {tab === 'asesores' ? <Asesores a={a} /> : null}
          {tab === 'tiempos' ? <Tiempos a={a} /> : null}
          {tab === 'ventas' ? <Ventas a={a} /> : null}
          {tab === 'postventa' ? <Postventa a={a} /> : null}
          {tab === 'satisfaccion' ? <Satisfaccion a={a} /> : null}
          {tab === 'temas' ? <Temas a={a} /> : null}
        </div>
      ) : null}
    </div>
  );
}

// ───────────────────────── building blocks ─────────────────────────
type Better = 'up' | 'down' | 'none';
/** Change vs the previous period. Colour says good/bad, the arrow and the text carry it too (never colour alone). */
function Delta({ cur, prev, better = 'up', days }: { cur: number | null | undefined; prev: number | null | undefined; better?: Better; days: number }) {
  const c = cur == null ? null : Number(cur);
  const p = prev == null ? null : Number(prev);
  const span = days === 1 ? 'el día anterior' : `los ${days} días anteriores`;
  // without a previous period there is nothing to compare: say nothing (the bar above says it once)
  if (c == null || p == null || p === 0) return null;
  const ch = ((c - p) / Math.abs(p)) * 100;
  if (Math.abs(ch) < 0.5)
    return (
      <span className="an-dl" title={`Igual que ${span}`}>
        = igual que antes
      </span>
    );
  const up = ch > 0;
  const good = better === 'none' ? null : better === 'up' ? up : !up;
  return (
    <span className={`an-dl ${good == null ? '' : good ? 'good' : 'bad'}`} title={`En ${span}: ${fmt(p, p % 1 ? 1 : 0)}`}>
      {up ? '▲' : '▼'} {fmt(Math.abs(ch), Math.abs(ch) < 10 ? 1 : 0)} % vs. anterior
    </span>
  );
}

function Tile({ k, v, sub, delta, title, tone }: { k: string; v: React.ReactNode; sub?: React.ReactNode; delta?: React.ReactNode; title?: string; tone?: 'warn' | 'bad' }) {
  return (
    <div className={`an-tile${tone ? ` ${tone}` : ''}`} title={title}>
      <div className="k">{k}</div>
      <div className="v">{v}</div>
      {sub ? <div className="s">{sub}</div> : null}
      {delta ? <div className="s">{delta}</div> : null}
    </div>
  );
}

function Card({ title, sub, children, action, span }: { title: string; sub?: React.ReactNode; children: React.ReactNode; action?: React.ReactNode; span?: 2 | 3 }) {
  return (
    <section className={`card an-card${span ? ` span${span}` : ''}`}>
      <div className="an-ch">
        <div style={{ minWidth: 0 }}>
          <h3>{title}</h3>
          {sub ? <div className="faint an-sub">{sub}</div> : null}
        </div>
        {action}
      </div>
      <div className="an-cb">{children}</div>
    </section>
  );
}

/** Horizontal bar list (one series, one hue): label · bar · value. Hover shows the exact figure. */
function Bars({
  rows,
  color = 'var(--s1)',
  fmtV = (n) => fmt(n),
  total,
  empty = 'Sin datos en el periodo.',
  labelW = 150,
}: {
  rows: { k: string; n: number; tip?: string; label?: string }[];
  color?: string;
  fmtV?: (n: number) => string;
  total?: number;
  empty?: string;
  labelW?: number;
}) {
  if (!rows.length) return <div className="faint an-empty">{empty}</div>;
  const max = Math.max(1e-9, ...rows.map((x) => Number(x.n)));
  return (
    <div>
      {rows.map((x) => {
        const share = total ? pct(Number(x.n), total) : null;
        return (
          <div
            className="hbar an-hb"
            style={{ gridTemplateColumns: `${labelW}px 1fr auto` }}
            key={x.k}
            title={x.tip ?? `${x.label ?? x.k}: ${fmtV(Number(x.n))}${share != null ? ` (${fmt(share, 1)} %)` : ''}`}
          >
            <span className="lb">{x.label ?? x.k}</span>
            <span className="tr">
              <i
                style={{
                  width: `${(Number(x.n) / max) * 100}%`,
                  background: color,
                }}
              />
            </span>
            <span className="vl">
              {fmtV(Number(x.n))}
              {share != null ? <small> {fmt(share, 0)} %</small> : null}
            </span>
          </div>
        );
      })}
    </div>
  );
}

function TableToggle({ on, set }: { on: boolean; set: (v: boolean) => void }) {
  return (
    <button className="btn xs" onClick={() => set(!on)}>
      {on ? 'Ver gráfico' : 'Ver tabla'}
    </button>
  );
}

function niceCeil(v: number): number {
  if (v <= 0) return 1;
  const p = Math.pow(10, Math.floor(Math.log10(v)));
  const f = v / p;
  return (f <= 1 ? 1 : f <= 2 ? 2 : f <= 5 ? 5 : 10) * p;
}

// ───────────────────────── Resumen ─────────────────────────
function Resumen({ a }: { a: Analytics }) {
  const k = a.kpis;
  const p = a.prev;
  const d = a.days_n;
  const contention = pct(k.ai_only, k.convs);
  const prevContention = pct(p.ai_only, p.convs);
  return (
    <>
      <NowStrip a={a} />
      <div className="an-tiles">
        <Tile k="Conversaciones" v={fmt(k.convs)} sub={`${fmt(k.contacts)} clientes · ${fmt(k.contacts_new)} nuevos`} delta={<Delta cur={k.convs} prev={p.convs} days={d} />} />
        <Tile k="Mensajes de clientes" v={fmt(k.inbound)} sub={k.convs ? `${fmt(k.inbound / k.convs, 1)} por conversación` : undefined} delta={<Delta cur={k.inbound} prev={p.inbound} days={d} />} />
        <Tile
          k="Resueltas solo por Nova"
          v={pctTxt(contention)}
          sub={`${fmt(k.ai_only)} de ${fmt(k.convs)} sin intervención humana`}
          delta={<Delta cur={contention} prev={prevContention} days={d} />}
          title="Conversaciones del periodo sin traspaso y sin ningún mensaje de un asesor"
        />
        <Tile
          k="Pasaron a un asesor"
          v={fmt(k.handed)}
          sub={`${fmt(k.handoffs)} traspasos · ${fmt(k.human)} con respuesta humana`}
          delta={<Delta cur={k.handed} prev={p.handed} better="none" days={d} />}
        />
        <Tile k="1.ª respuesta de Nova" v={dur(k.first_resp_p50)} sub="mediana desde el primer mensaje" delta={<Delta cur={k.first_resp_p50} prev={p.first_resp_p50} better="down" days={d} />} />
        <Tile
          k="1.ª respuesta humana"
          v={dur(k.human_first_p50)}
          sub={`mediana tras el traspaso · ${fmt(k.handoffs_answered)} de ${fmt(k.handoffs)} atendidos`}
          delta={<Delta cur={k.human_first_p50} prev={p.human_first_p50} better="down" days={d} />}
          tone={k.human_first_p50 != null && k.human_first_p50 > 1800 ? 'warn' : undefined}
        />
        <Tile
          k="Tiempo de resolución"
          v={dur(k.resolution_p50)}
          sub={`mediana · ${fmt(k.resolved)} resueltas`}
          delta={<Delta cur={k.resolution_p50} prev={p.resolution_p50} better="down" days={d} />}
        />
        <Tile k="Ventas ganadas" v={fmt(k.won)} sub={`${money(k.won_usd)} en carrito`} delta={<Delta cur={k.won} prev={p.won} days={d} />} />
        <Tile k="Links de compra" v={fmt(k.links)} sub={`${money(k.links_usd)} · ${fmt(k.links_convs)} conversaciones`} delta={<Delta cur={k.links_usd} prev={p.links_usd} days={d} />} />
        <Tile k="Pedidos asignados" v={fmt(k.orders)} sub={`${money(k.orders_usd)} asignados en Odoo`} delta={<Delta cur={k.orders_usd} prev={p.orders_usd} days={d} />} />
        <Tile
          k="Costo de la IA"
          v={aiMoney(k.ai_cost)}
          sub={k.convs ? `${aiMoney(k.ai_cost / k.convs)} por conversación` : undefined}
          delta={<Delta cur={k.ai_cost} prev={p.ai_cost} better="down" days={d} />}
        />
        <Tile
          k="Satisfacción (NPS)"
          v={k.nps == null ? '—' : fmt(k.nps)}
          sub={k.csat_n ? `${fmt(k.csat_n)} respuestas · promedio ${score(k.csat_avg)}/10` : 'Sin respuestas en el periodo'}
          delta={<Delta cur={k.nps} prev={p.nps} days={d} />}
        />
      </div>

      <div className="an-grid">
        <Daily a={a} />
        <Card title="Por dónde entran" sub="Conversaciones nuevas; el % es la parte del total. Pasa el cursor para ver lo que Nova resolvió sola.">
          <Bars
            rows={a.by_channel.map((x) => ({
              k: x.k,
              label: channelLabel(x.k),
              n: x.n,
              tip: `${channelLabel(x.k)}: ${fmt(x.n)} conversaciones · ${fmt(x.ai_only)} solo IA (${pctTxt(pct(x.ai_only, x.n))})`,
            }))}
            total={k.convs}
            labelW={110}
          />
          {a.by_brand.length > 1 ? (
            <>
              <h4 className="an-h4">Por marca</h4>
              <Bars
                rows={a.by_brand.map((x) => ({
                  k: x.k ?? '-',
                  label: brandLabel(x.k),
                  n: x.n,
                }))}
                total={k.convs}
                color="var(--s2)"
                labelW={110}
              />
            </>
          ) : null}
          <h4 className="an-h4">Por tema</h4>
          <Bars
            rows={a.by_vertical.map((x) => ({
              k: x.k,
              label: verticalLabel(x.k),
              n: x.n,
            }))}
            total={k.convs}
            color="var(--s3)"
            labelW={110}
          />
        </Card>
        <Heatmap a={a} />
        <Card title="Lo que más preguntan" sub="Top 10 de la intención de cada conversación">
          <Bars
            rows={a.topics.intents.map((x) => ({
              k: x.k,
              label: intentLabel(x.k),
              n: x.n,
            }))}
            total={k.convs}
            labelW={170}
          />
        </Card>
      </div>
    </>
  );
}

function NowStrip({ a }: { a: Analytics }) {
  const n = a.now;
  return (
    <div className="an-now" aria-label="Estado en este momento">
      <span className="lbl">
        <span className="dot" aria-hidden="true" /> Ahora
      </span>
      <span>
        <b>{fmt(n.open)}</b> abiertas
      </span>
      <span>
        <b>{fmt(n.open_ai)}</b> con Nova
      </span>
      <span className={n.awaiting ? 'warn' : ''}>
        <b>{fmt(n.awaiting)}</b> esperando asesor
        {n.awaiting && n.oldest_wait_s != null ? ` · la más antigua hace ${dur(n.oldest_wait_s)}` : ''}
      </span>
      <span className={n.unassigned ? 'warn' : ''}>
        <b>{fmt(n.unassigned)}</b> sin asignar
      </span>
    </div>
  );
}

type DailyMetric = 'convs' | 'handoffs' | 'won' | 'links';
const DAILY_METRICS: { key: DailyMetric; label: string }[] = [
  { key: 'convs', label: 'Conversaciones' },
  { key: 'handoffs', label: 'Traspasos' },
  { key: 'won', label: 'Ventas' },
  { key: 'links', label: 'Links' },
];
function Daily({ a }: { a: Analytics }) {
  const [metric, setMetric] = useState<DailyMetric>('convs');
  const [table, setTable] = useState(false);
  const days = a.daily ?? [];
  const W = 1100,
    H = 190,
    padL = 34,
    padB = 24,
    padT = 8;
  const n = Math.max(1, days.length);
  const val = (x: (typeof days)[number]) => Number(x[metric]);
  const max = Math.max(0, ...days.map(val));
  const top = niceCeil(max);
  const cw = (W - padL) / n;
  const bw = Math.max(2, Math.min(30, cw * 0.7));
  const ih = H - padB - padT;
  const every = Math.ceil(n / 12);
  const stacked = metric === 'convs';
  const y = (v: number) => padT + ih - (v / top) * ih;
  return (
    <Card
      title="Día a día"
      span={2}
      sub={stacked ? 'Conversaciones nuevas: resueltas solo por Nova y las que tuvieron un asesor' : DAILY_METRICS.find((m) => m.key === metric)?.label}
      action={
        <div className="row" style={{ gap: 8 }}>
          <div className="seg" role="group" aria-label="Indicador diario">
            {DAILY_METRICS.map((m) => (
              <button key={m.key} aria-pressed={metric === m.key} onClick={() => setMetric(m.key)}>
                {m.label}
              </button>
            ))}
          </div>
          <TableToggle on={table} set={setTable} />
        </div>
      }
    >
      {table ? (
        <div className="tbl-wrap" style={{ maxHeight: 260 }}>
          <table className="t an-t">
            <thead>
              <tr>
                <th>Día</th>
                <th className="r">Conversaciones</th>
                <th className="r">Solo Nova</th>
                <th className="r">Traspasos</th>
                <th className="r">Ventas</th>
                <th className="r">Links</th>
              </tr>
            </thead>
            <tbody>
              {[...days].reverse().map((x) => (
                <tr key={x.d}>
                  <td>{dayLabel(x.d)}</td>
                  <td className="r tnum">{fmt(x.convs)}</td>
                  <td className="r tnum">{fmt(x.ai_only)}</td>
                  <td className="r tnum">{fmt(x.handoffs)}</td>
                  <td className="r tnum">{fmt(x.won)}</td>
                  <td className="r tnum">{fmt(x.links)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      ) : (
        <div className="chart">
          {stacked ? (
            <div className="an-legend">
              <span>
                <i style={{ background: 'var(--s1)' }} /> Solo Nova
              </span>
              <span>
                <i style={{ background: 'var(--s3)' }} /> Con asesor
              </span>
            </div>
          ) : null}
          <svg viewBox={`0 0 ${W} ${H}`} role="img" aria-label={`${DAILY_METRICS.find((m) => m.key === metric)?.label} por día`}>
            <g className="grid">
              {[0, top / 2, top].map((t) => (
                <g key={t}>
                  <line x1={padL} x2={W} y1={y(t)} y2={y(t)} />
                  <text x={padL - 6} y={y(t) + 4} textAnchor="end">
                    {max > 0 ? fmt(t, t % 1 ? 1 : 0) : t === 0 ? '0' : ''}
                  </text>
                </g>
              ))}
            </g>
            {days.map((x, i) => {
              const bx = padL + i * cw + (cw - bw) / 2;
              const total = val(x);
              const ai = stacked ? Math.min(Number(x.ai_only), total) : total;
              const rest = total - ai;
              const tip = stacked
                ? `${dayLabel(x.d)}: ${fmt(total)} conversaciones · ${fmt(ai)} solo Nova · ${fmt(rest)} con asesor`
                : `${dayLabel(x.d)}: ${fmt(total)} ${DAILY_METRICS.find((m) => m.key === metric)?.label.toLowerCase()}`;
              const hAi = (ai / top) * ih;
              const hRest = (rest / top) * ih;
              return (
                <g key={x.d}>
                  {/* hover target bigger than the mark */}
                  <rect x={padL + i * cw} y={padT} width={cw} height={ih} fill="transparent" data-tip="">
                    <title>{tip}</title>
                  </rect>
                  {ai > 0 ? <rect x={bx} y={y(ai)} width={bw} height={Math.max(hAi, 1.5)} rx={rest > 0 ? 0 : 3} fill="var(--s1)" pointerEvents="none" /> : null}
                  {rest > 0 ? <rect x={bx} y={y(total)} width={bw} height={Math.max(hRest - (ai > 0 ? 2 : 0), 1.5)} rx={3} fill={stacked ? 'var(--s3)' : 'var(--s1)'} pointerEvents="none" /> : null}
                  {i % every === 0 || i === n - 1 ? (
                    <text x={padL + i * cw + cw / 2} y={H - 7} textAnchor="middle">
                      {dayLabel(x.d)}
                    </text>
                  ) : null}
                </g>
              );
            })}
          </svg>
        </div>
      )}
    </Card>
  );
}

function Heatmap({ a }: { a: Analytics }) {
  const [table, setTable] = useState(false);
  const grid = useMemo(() => {
    const g = Array.from({ length: 7 }, () => Array<number>(24).fill(0));
    for (const c of a.heat ?? []) g[c.dow - 1][c.h] += Number(c.n);
    return g;
  }, [a.heat]);
  const max = Math.max(0, ...grid.flat());
  const peaks = (a.heat ?? [])
    .slice()
    .sort((x, y) => y.n - x.n)
    .slice(0, 8);
  const total = grid.flat().reduce((s, v) => s + v, 0);
  return (
    <Card
      title="Horas pico"
      span={2}
      sub={`Mensajes de clientes por día y hora${peaks[0] ? ` · pico: ${DOW[peaks[0].dow - 1]} ${peaks[0].h}:00 (${fmt(peaks[0].n)})` : ''}`}
      action={<TableToggle on={table} set={setTable} />}
    >
      {!total ? (
        <div className="faint an-empty">Sin mensajes en el periodo.</div>
      ) : table ? (
        <table className="t an-t">
          <thead>
            <tr>
              <th>Franja</th>
              <th className="r">Mensajes</th>
              <th className="r">% del total</th>
            </tr>
          </thead>
          <tbody>
            {peaks.map((x) => (
              <tr key={`${x.dow}-${x.h}`}>
                <td>
                  {DOW[x.dow - 1]} {x.h}:00–{x.h + 1}:00
                </td>
                <td className="r tnum">{fmt(x.n)}</td>
                <td className="r tnum">{pctTxt(pct(x.n, total), 1)}</td>
              </tr>
            ))}
          </tbody>
        </table>
      ) : (
        <div className="an-heat" role="img" aria-label="Mapa de calor de mensajes por día y hora">
          <span />
          {Array.from({ length: 24 }, (_, h) => (
            <span key={h} className="hh">
              {h % 3 === 0 ? h : ''}
            </span>
          ))}
          {grid.map((row, di) => (
            <Row key={di} label={DOW[di]} row={row} max={max} />
          ))}
        </div>
      )}
    </Card>
  );
}
function Row({ label, row, max }: { label: string; row: number[]; max: number }) {
  return (
    <>
      <span className="dl">{label}</span>
      {row.map((v, h) => (
        <span
          key={h}
          className="c"
          title={`${label} ${h}:00–${h + 1}:00: ${fmt(v)} mensajes`}
          style={
            v
              ? {
                  background: `color-mix(in oklab, var(--s1) ${Math.round(15 + (v / max) * 85)}%, var(--surface))`,
                }
              : undefined
          }
        />
      ))}
    </>
  );
}

// ───────────────────────── Agente IA ─────────────────────────
function AgenteIA({ a }: { a: Analytics }) {
  const k = a.kpis;
  const ai = a.ai;
  const contention = pct(k.ai_only, k.convs);
  const outcomeTotal = ai.outcomes.reduce((s, x) => s + Number(x.n), 0);
  const blocked = ai.outcomes.find((x) => x.k === 'blocked')?.n ?? 0;
  const perSale = k.won ? Number(ai.cost) / k.won : null;
  return (
    <>
      <div className="an-tiles">
        <Tile
          k="Contención"
          v={pctTxt(contention)}
          sub={`${fmt(k.ai_only)} de ${fmt(k.convs)} conversaciones sin asesor`}
          delta={<Delta cur={contention} prev={pct(a.prev.ai_only, a.prev.convs)} days={a.days_n} />}
        />
        <Tile
          k="Traspasos a humano"
          v={fmt(k.handoffs)}
          sub={`${fmt(k.handed)} conversaciones · ${pctTxt(pct(k.handed, k.convs))}`}
          delta={<Delta cur={k.handoffs} prev={a.prev.handoffs} better="down" days={a.days_n} />}
        />
        <Tile k="Turnos de Nova" v={fmt(ai.turns)} sub={`${fmt(ai.msgs)} mensajes enviados`} />
        <Tile k="1.ª respuesta" v={dur(ai.first_p50)} sub={`mediana · el 90 % en ${dur(ai.first_p90)} o menos`} />
        <Tile k="Tiempo por turno" v={ai.latency_p50 == null ? '—' : dur(Number(ai.latency_p50) / 1000)} sub={`mediana · p90 ${ai.latency_p90 == null ? '—' : dur(Number(ai.latency_p90) / 1000)}`} />
        <Tile k="Bloqueos del verificador" v={fmt(blocked)} sub={`${pctTxt(pct(blocked, outcomeTotal), 1)} de los turnos`} tone={blocked && pct(blocked, outcomeTotal)! > 5 ? 'warn' : undefined} />
        <Tile
          k="Costo"
          v={aiMoney(ai.cost)}
          sub={k.convs ? `${aiMoney(Number(ai.cost) / k.convs)} por conversación` : undefined}
          delta={<Delta cur={k.ai_cost} prev={a.prev.ai_cost} better="down" days={a.days_n} />}
        />
        <Tile k="Costo por venta ganada" v={perSale == null ? '—' : aiMoney(perSale)} sub={k.won ? `${fmt(k.won)} ventas en el periodo` : 'Sin ventas en el periodo'} />
      </div>
      <div className="an-grid">
        <Card title="Por qué pasa a un asesor" sub="Motivo de cada traspaso del periodo">
          <Bars
            rows={a.handoff_reasons.map((x) => ({
              k: x.k ?? 'otro',
              label: handoffReasonLabel(x.k) || 'otro',
              n: x.n,
            }))}
            total={k.handoffs}
            color="var(--s2)"
            labelW={200}
          />
        </Card>
        <Card title="Resultado de los turnos" sub="Qué hizo Nova en cada turno">
          <Bars
            rows={ai.outcomes.map((x) => ({
              k: x.k,
              label: AI_OUTCOME_LABEL[x.k as AiOutcome] ?? x.k,
              n: x.n,
            }))}
            total={outcomeTotal}
            labelW={150}
          />
        </Card>
        <Card title="Contención por canal" sub="% de conversaciones que Nova resolvió sola en cada canal">
          <Bars
            rows={a.by_channel.map((x) => ({
              k: x.k,
              label: channelLabel(x.k),
              n: pct(x.ai_only, x.n) ?? 0,
              tip: `${channelLabel(x.k)}: ${fmt(x.ai_only)} de ${fmt(x.n)} solo Nova`,
            }))}
            fmtV={(n) => `${fmt(n, 0)} %`}
            color="var(--s3)"
            labelW={110}
          />
        </Card>
        <Card title="Lo que Nova más ofrece" sub="Fichas de producto enviadas, por conversaciones">
          <Bars
            rows={a.topics.offered.map((x) => ({
              k: x.k,
              n: x.convs,
              tip: `${x.k}: ${fmt(x.convs)} conversaciones · ${fmt(x.n)} fichas${x.usd ? ` · ${money(x.usd)}` : ''}`,
            }))}
            labelW={220}
          />
        </Card>
      </div>
    </>
  );
}

// ───────────────────────── Asesores ─────────────────────────
type SortKey = keyof Pick<AnalyticsAdvisor, 'name' | 'assigned' | 'attended' | 'msgs' | 'first_p50' | 'reply_p50' | 'resolved' | 'open_now' | 'won' | 'won_usd' | 'orders' | 'csat_avg'>;
const ADV_COLS: {
  key: SortKey;
  label: string;
  title: string;
  f: (x: AnalyticsAdvisor) => React.ReactNode;
}[] = [
  {
    key: 'assigned',
    label: 'Recibidas',
    title: 'Conversaciones que el reparto le asignó en el periodo',
    f: (x) => fmt(x.assigned),
  },
  {
    key: 'attended',
    label: 'Atendidas',
    title: 'Conversaciones en las que escribió al menos un mensaje',
    f: (x) => fmt(x.attended),
  },
  {
    key: 'msgs',
    label: 'Mensajes',
    title: 'Mensajes enviados al cliente (sin notas internas)',
    f: (x) => fmt(x.msgs),
  },
  {
    key: 'first_p50',
    label: '1.ª resp.',
    title: 'Mediana desde el traspaso hasta su primer mensaje',
    f: (x) => dur(x.first_p50),
  },
  {
    key: 'reply_p50',
    label: 'Resp.',
    title: 'Mediana de lo que espera el cliente por su respuesta',
    f: (x) => dur(x.reply_p50),
  },
  {
    key: 'resolved',
    label: 'Resueltas',
    title: 'Conversaciones suyas resueltas en el periodo',
    f: (x) => fmt(x.resolved),
  },
  {
    key: 'open_now',
    label: 'Abiertas',
    title: 'Conversaciones suyas abiertas ahora',
    f: (x) => fmt(x.open_now),
  },
  {
    key: 'won',
    label: 'Ventas',
    title: 'Ventas que él o ella marcó como ganadas',
    f: (x) => fmt(x.won),
  },
  {
    key: 'won_usd',
    label: 'Monto',
    title: 'Monto del carrito de esas ventas',
    f: (x) => money(x.won_usd),
  },
  {
    key: 'orders',
    label: 'Pedidos',
    title: 'Pedidos de Odoo que asignó a sus conversaciones',
    f: (x) => fmt(x.orders),
  },
  {
    key: 'csat_avg',
    label: 'Encuesta',
    title: 'Promedio de 0 a 10 de las encuestas de sus conversaciones',
    f: (x) => (x.csat_n ? `${score(x.csat_avg)} (${x.csat_n})` : '—'),
  },
];
function Asesores({ a }: { a: Analytics }) {
  const [sort, setSort] = useState<{ key: SortKey; desc: boolean }>({
    key: 'attended',
    desc: true,
  });
  const rows = useMemo(() => {
    const r = [...a.advisors];
    r.sort((x, y) => {
      const vx = x[sort.key];
      const vy = y[sort.key];
      if (typeof vx === 'string' || typeof vy === 'string') return String(vx).localeCompare(String(vy)) * (sort.desc ? -1 : 1);
      // nulls always last
      if (vx == null) return 1;
      if (vy == null) return -1;
      return (Number(vx) - Number(vy)) * (sort.desc ? -1 : 1);
    });
    return r;
  }, [a.advisors, sort]);
  const tot = a.advisors.reduce(
    (s, x) => ({
      attended: s.attended + x.attended,
      msgs: s.msgs + x.msgs,
      won: s.won + x.won,
    }),
    { attended: 0, msgs: 0, won: 0 },
  );
  const by = (key: SortKey) =>
    setSort((s) => ({
      key,
      desc: s.key === key ? !s.desc : key !== 'name' && key !== 'first_p50' && key !== 'reply_p50',
    }));
  const arrow = (key: SortKey) => (sort.key === key ? (sort.desc ? ' ↓' : ' ↑') : '');
  return (
    <>
      <div className="an-tiles">
        <Tile k="Asesores activos" v={fmt(a.advisors.filter((x) => x.msgs > 0).length)} sub={`${fmt(a.advisors.length)} con actividad o asignaciones`} />
        <Tile k="Conversaciones atendidas" v={fmt(tot.attended)} sub={`${fmt(a.kpis.human)} conversaciones nuevas con respuesta humana`} />
        <Tile k="Mensajes de asesores" v={fmt(tot.msgs)} sub={tot.attended ? `${fmt(tot.msgs / tot.attended, 1)} por conversación` : undefined} />
        <Tile
          k="1.ª respuesta tras traspaso"
          v={dur(a.times.human_first_p50)}
          sub="mediana del equipo"
          delta={<Delta cur={a.kpis.human_first_p50} prev={a.prev.human_first_p50} better="down" days={a.days_n} />}
        />
        <Tile k="Respuesta al cliente" v={dur(a.times.reply_p50)} sub={`mediana · p90 ${dur(a.times.reply_p90)}`} />
        <Tile k="Ventas de asesores" v={fmt(tot.won)} sub={`${fmt(a.sales.won_by_ai)} las cerró Nova`} />
      </div>
      <Card title="Por asesor" sub="Haz clic en una columna para ordenar. Pasa el cursor por el título para ver qué mide.">
        {rows.length ? (
          <div className="tbl-wrap">
            <table className="t an-t">
              <thead>
                <tr>
                  <th>
                    <button onClick={() => by('name')}>Asesor{arrow('name')}</button>
                  </th>
                  {ADV_COLS.map((c) => (
                    <th key={c.key} className="r" title={c.title}>
                      <button onClick={() => by(c.key)}>
                        {c.label}
                        {arrow(c.key)}
                      </button>
                    </th>
                  ))}
                </tr>
              </thead>
              <tbody>
                {rows.map((x) => (
                  <tr key={x.user_id} style={{ cursor: 'default' }}>
                    <td>
                      <b>{x.name}</b>
                    </td>
                    {ADV_COLS.map((c) => (
                      <td key={c.key} className="r tnum">
                        {c.f(x)}
                      </td>
                    ))}
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        ) : (
          <div className="faint an-empty">Ningún asesor tuvo actividad en el periodo.</div>
        )}
      </Card>
      {rows.length ? (
        <div className="an-grid">
          <Card title="Conversaciones atendidas por asesor">
            <Bars rows={rows.filter((x) => x.attended).map((x) => ({ k: x.user_id, label: x.name, n: x.attended }))} total={tot.attended} labelW={150} />
          </Card>
          <Card title="1.ª respuesta tras el traspaso" sub="Mediana por asesor; más corta es mejor">
            <Bars
              rows={rows
                .filter((x) => x.first_p50 != null)
                .map((x) => ({
                  k: x.user_id,
                  label: x.name,
                  n: Number(x.first_p50),
                }))}
              fmtV={dur}
              color="var(--s2)"
              labelW={150}
              empty="Sin traspasos atendidos en el periodo."
            />
          </Card>
        </div>
      ) : null}
    </>
  );
}

// ───────────────────────── Tiempos ─────────────────────────
function Tiempos({ a }: { a: Analytics }) {
  const t = a.times;
  const answered = pct(t.handoffs_answered, t.handoffs);
  const inSla = pct(t.handoffs_in_sla, t.handoffs);
  return (
    <>
      <div className="an-tiles">
        <Tile
          k="1.ª respuesta de Nova"
          v={dur(a.ai.first_p50)}
          sub={`mediana · p90 ${dur(a.ai.first_p90)}`}
          delta={<Delta cur={a.kpis.first_resp_p50} prev={a.prev.first_resp_p50} better="down" days={a.days_n} />}
        />
        <Tile
          k="1.ª respuesta humana"
          v={dur(t.human_first_p50)}
          sub={`desde el traspaso · p90 ${dur(t.human_first_p90)}`}
          delta={<Delta cur={a.kpis.human_first_p50} prev={a.prev.human_first_p50} better="down" days={a.days_n} />}
          tone={t.human_first_p50 != null && t.human_first_p50 > 1800 ? 'warn' : undefined}
        />
        <Tile k="Respuesta del asesor" v={dur(t.reply_p50)} sub={`lo que espera el cliente · p90 ${dur(t.reply_p90)}`} />
        <Tile
          k="Resolución"
          v={dur(t.resolution_p50)}
          sub={`de abierta a resuelta · p90 ${dur(t.resolution_p90)}`}
          delta={<Delta cur={a.kpis.resolution_p50} prev={a.prev.resolution_p50} better="down" days={a.days_n} />}
        />
        <Tile
          k="Traspasos atendidos"
          v={pctTxt(answered)}
          sub={`${fmt(t.handoffs_answered)} de ${fmt(t.handoffs)} con respuesta de un asesor`}
          tone={answered != null && answered < 80 ? 'warn' : undefined}
        />
        <Tile
          k="Dentro del SLA"
          v={pctTxt(inSla)}
          sub={`${fmt(t.handoffs_in_sla)} de ${fmt(t.handoffs)} respondidos a tiempo (SLA de la cola, 15 min por defecto)`}
          tone={inSla != null && inSla < 80 ? 'bad' : undefined}
        />
      </div>
      <Card title="Cumplimiento de los traspasos" sub="Qué pasó con cada traspaso del periodo">
        <div
          className="an-stack"
          role="img"
          aria-label={`${fmt(t.handoffs_in_sla)} a tiempo, ${fmt(t.handoffs_answered - t.handoffs_in_sla)} tarde, ${fmt(t.handoffs - t.handoffs_answered)} sin respuesta`}
        >
          {[
            { n: t.handoffs_in_sla, c: 'var(--s3)', l: 'A tiempo' },
            {
              n: t.handoffs_answered - t.handoffs_in_sla,
              c: 'var(--s4)',
              l: 'Tarde',
            },
            {
              n: t.handoffs - t.handoffs_answered,
              c: 'var(--s2)',
              l: 'Sin respuesta humana',
            },
          ]
            .filter((x) => x.n > 0)
            .map((x) => (
              <i key={x.l} style={{ flex: x.n, background: x.c }} title={`${x.l}: ${fmt(x.n)} (${pctTxt(pct(x.n, t.handoffs))})`} />
            ))}
        </div>
        <div className="an-legend" style={{ marginTop: 8 }}>
          <span>
            <i style={{ background: 'var(--s3)' }} /> A tiempo · {fmt(t.handoffs_in_sla)}
          </span>
          <span>
            <i style={{ background: 'var(--s4)' }} /> Tarde · {fmt(t.handoffs_answered - t.handoffs_in_sla)}
          </span>
          <span>
            <i style={{ background: 'var(--s2)' }} /> Sin respuesta humana · {fmt(t.handoffs - t.handoffs_answered)}
          </span>
        </div>
        <p className="faint" style={{ fontSize: 12, margin: '10px 0 0' }}>
          «Sin respuesta humana» incluye traspasos que se cerraron sin que un asesor escribiera (el cliente ya no respondió o Nova lo resolvió después). Las medianas dicen cuánto espera el cliente
          típico; el p90, cuánto esperan los casos más lentos.
        </p>
      </Card>
    </>
  );
}

// ───────────────────────── Ventas ─────────────────────────
function Ventas({ a }: { a: Analytics }) {
  const s = a.sales;
  const k = a.kpis;
  const d = a.days_n;
  const funnel = [...s.funnel, { key: 'won', name: 'Ganada', n: s.won_any }];
  const top = Math.max(1, ...funnel.map((x) => x.n));
  const closeRate = pct(s.won_any, s.convs);
  return (
    <>
      <div className="an-tiles">
        <Tile k="Conversaciones de venta" v={fmt(s.convs)} sub="iniciadas en el periodo" />
        <Tile k="Ventas ganadas" v={fmt(s.won)} sub={`${fmt(s.won_by_ai)} por Nova · ${fmt(s.won_by_user)} por asesores`} delta={<Delta cur={k.won} prev={a.prev.won} days={d} />} />
        <Tile k="Monto ganado" v={money(s.won_usd)} sub="carrito de las ventas ganadas" delta={<Delta cur={k.won_usd} prev={a.prev.won_usd} days={d} />} />
        <Tile k="Tasa de cierre" v={pctTxt(closeRate)} sub={`${fmt(s.won_any)} ganadas de ${fmt(s.convs)} · ${fmt(s.lost_any)} perdidas`} />
        <Tile k="Links de compra" v={fmt(s.links)} sub={`${money(s.links_usd)} · ${fmt(s.links_convs)} conversaciones`} delta={<Delta cur={k.links_usd} prev={a.prev.links_usd} days={d} />} />
        <Tile
          k="Terminaron en pedido"
          v={fmt(s.orders)}
          sub={`${money(s.orders_usd)} · ${fmt(s.orders_from_links)} venían de un link`}
          delta={<Delta cur={k.orders_usd} prev={a.prev.orders_usd} days={d} />}
        />
        <Tile
          k="Ticket promedio"
          v={s.orders && Number(s.orders_usd) ? money(Number(s.orders_usd) / s.orders) : s.won && Number(s.won_usd) ? money(Number(s.won_usd) / s.won) : '—'}
          sub={s.orders ? 'por pedido asignado' : s.won && Number(s.won_usd) ? 'por venta ganada' : 'sin montos en el periodo'}
        />
        <Tile k="Pago asistido" v={fmt(s.pago_asistido)} sub="traspasos para cobrar con un asesor" />
      </div>
      <div className="an-grid">
        <Card title="Embudo de ventas" sub="Cuántas conversaciones de venta del periodo llegaron a cada etapa (o más lejos)">
          <div className="an-funnel">
            {funnel.map((x, i) => {
              const prev = i ? funnel[i - 1].n : null;
              const step = prev ? pct(x.n, prev) : null;
              return (
                <div key={x.key} className="row-f" title={`${x.name}: ${fmt(x.n)}${step != null ? ` · ${fmt(step, 0)} % de la etapa anterior` : ''}`}>
                  <span className="lb">{x.name}</span>
                  <span className="tr">
                    <i
                      style={{
                        width: `${(x.n / top) * 100}%`,
                        background: x.key === 'won' ? 'var(--s3)' : 'var(--s1)',
                      }}
                    />
                  </span>
                  <span className="vl">{fmt(x.n)}</span>
                  <span className="cr">{step != null ? `${fmt(step, 0)} %` : ''}</span>
                </div>
              );
            })}
          </div>
        </Card>
        <Card title="Motivos de pérdida" sub={`${fmt(s.lost)} ventas perdidas en el periodo`}>
          <Bars rows={s.lost_reasons} total={s.lost} color="var(--s2)" labelW={200} empty="Ninguna venta perdida en el periodo." />
        </Card>
        <Card title="Productos vendidos" sub="De los carritos de las ventas ganadas">
          <Bars
            rows={s.top_products.map((x) => ({
              k: x.k,
              n: Number(x.usd ?? 0),
              tip: `${x.k}: ${fmt(x.qty)} unidades · ${money(x.usd)}`,
            }))}
            fmtV={money}
            color="var(--s3)"
            labelW={220}
            empty="Sin ventas ganadas con carrito en el periodo."
          />
        </Card>
        <Card title="Por marca">
          {s.by_brand.length ? (
            <table className="t an-t">
              <thead>
                <tr>
                  <th>Marca</th>
                  <th className="r">Ganadas</th>
                  <th className="r">Monto</th>
                  <th className="r">Links</th>
                  <th className="r">Pedidos</th>
                  <th className="r">Monto pedidos</th>
                </tr>
              </thead>
              <tbody>
                {s.by_brand.map((x) => (
                  <tr key={x.k} style={{ cursor: 'default' }}>
                    <td>{brandLabel(x.k)}</td>
                    <td className="r tnum">{fmt(x.won)}</td>
                    <td className="r tnum">{money(x.won_usd)}</td>
                    <td className="r tnum">{fmt(x.links)}</td>
                    <td className="r tnum">{fmt(x.orders)}</td>
                    <td className="r tnum">{money(x.orders_usd)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          ) : (
            <div className="faint an-empty">Sin datos en el periodo.</div>
          )}
        </Card>
      </div>
      <p className="faint an-note">
        Pedidos: los que un asesor asignó a la conversación desde la ficha (buscador de Odoo)
        {s.orders_auto ? ` y ${fmt(s.orders_auto)} detectados automáticamente` : ''}. Montos en Bs. convertidos a la tasa BCV del día de la asignación. Venta ganada: la conversación pasó a la etapa
        Ganada; su monto es el carrito de la conversación.
      </p>
    </>
  );
}

// ───────────────────────── Postventa y garantías ─────────────────────────
const SERVICE_TITLE: Record<string, string> = {
  pedidos: 'Pedidos (postventa)',
  garantias: 'Garantías',
};
function Postventa({ a }: { a: Analytics }) {
  if (!a.service.length) return <Empty icon="truck" title="Sin embudos de postventa ni garantías activos" />;
  return (
    <div className="an-grid">
      {a.service.map((v) => {
        const st = v.stages ?? [];
        const maxNow = Math.max(1, ...st.map((x) => x.now));
        const maxP = Math.max(1, ...st.map((x) => x.period));
        const openNow = st.filter((x) => x.kind === 'open').reduce((s, x) => s + x.now, 0);
        return (
          <Card key={v.vertical} title={SERVICE_TITLE[v.vertical] ?? v.vertical} sub={`${fmt(openNow)} casos abiertos ahora`} span={2}>
            <table className="t an-t">
              <thead>
                <tr>
                  <th>Etapa</th>
                  <th style={{ width: '32%' }}>Ahora</th>
                  <th style={{ width: '32%' }}>Pasaron en el periodo</th>
                </tr>
              </thead>
              <tbody>
                {st.map((x) => (
                  <tr key={x.key} style={{ cursor: 'default' }}>
                    <td>
                      {x.name}
                      {x.kind !== 'open' ? (
                        <span className="pill ok" style={{ marginLeft: 6 }}>
                          cierre
                        </span>
                      ) : null}
                    </td>
                    <td>
                      <MiniBar n={x.now} max={maxNow} color="var(--s2)" />
                    </td>
                    <td>
                      <MiniBar n={x.period} max={maxP} color="var(--s1)" />
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </Card>
        );
      })}
    </div>
  );
}
function MiniBar({ n, max, color }: { n: number; max: number; color: string }) {
  return (
    <span className="an-mini">
      <span className="tr">{n ? <i style={{ width: `${(n / max) * 100}%`, background: color }} /> : null}</span>
      <b className="tnum">{fmt(n)}</b>
    </span>
  );
}

// ───────────────────────── Satisfacción ─────────────────────────
function Satisfaccion({ a }: { a: Analytics }) {
  const c = a.csat;
  const rate = pct(c.answered, c.sent);
  const dist = Array.from({ length: 11 }, (_, i) => ({
    s: i,
    n: Number(c.dist.find((x) => Number(x.s) === i)?.n ?? 0),
  }));
  const max = Math.max(1, ...dist.map((x) => x.n));
  return (
    <>
      <div className="an-tiles">
        <Tile k="Encuestas enviadas" v={fmt(c.sent)} />
        <Tile k="Respondidas" v={fmt(c.answered)} sub={`tasa de respuesta ${pctTxt(rate)}`} />
        <Tile k="NPS" v={c.nps == null ? '—' : fmt(c.nps)} sub="promotores (9–10) menos detractores (0–6)" delta={<Delta cur={a.kpis.nps} prev={a.prev.nps} days={a.days_n} />} />
        <Tile k="Promedio" v={c.avg == null ? '—' : `${score(c.avg)}/10`} delta={<Delta cur={a.kpis.csat_avg} prev={a.prev.csat_avg} days={a.days_n} />} />
        <Tile k="Atendidas por Nova" v={c.ai == null ? '—' : `${score(c.ai)}/10`} sub="promedio" />
        <Tile k="Atendidas por asesor" v={c.human == null ? '—' : `${score(c.human)}/10`} sub="promedio" />
      </div>
      <Card title="Distribución de las notas" sub="De 0 a 10. El detalle y los comentarios están en Encuestas.">
        {c.answered ? (
          <div className="an-dist">
            {dist.map((x) => (
              <div key={x.s} title={`Nota ${x.s}: ${fmt(x.n)} respuestas`}>
                <span className="bar">
                  <i
                    style={{
                      height: `${(x.n / max) * 100}%`,
                      background: x.s >= 9 ? 'var(--s3)' : x.s >= 7 ? 'var(--s4)' : 'var(--s2)',
                    }}
                  />
                </span>
                <b className="tnum">{x.n || ''}</b>
                <span className="faint">{x.s}</span>
              </div>
            ))}
          </div>
        ) : (
          <div className="faint an-empty">Todavía no hay respuestas en el periodo.</div>
        )}
      </Card>
    </>
  );
}

// ───────────────────────── Temas y productos ─────────────────────────
function Temas({ a }: { a: Analytics }) {
  const t = a.topics;
  const kn = (rows: AnalyticsKN[]) => rows.map((x) => ({ k: x.k, n: x.n }));
  return (
    <div className="an-grid">
      <Card title="Top 10: lo que más preguntan" sub="Intención de cada conversación nueva">
        <Bars
          rows={t.intents.map((x) => ({
            k: x.k,
            label: intentLabel(x.k),
            n: x.n,
          }))}
          total={a.kpis.convs}
          labelW={180}
        />
      </Card>
      <Card title="Top 10: productos que Nova más ofrece" sub="Fichas enviadas; la barra cuenta conversaciones distintas">
        <Bars
          rows={t.offered.map((x) => ({
            k: x.k,
            n: x.convs,
            tip: `${x.k}: ${fmt(x.convs)} conversaciones · ${fmt(x.n)} fichas enviadas${x.usd ? ` · ${money(x.usd)}` : ''}`,
          }))}
          labelW={230}
        />
      </Card>
      <Card title="Top 10: productos que más interesan" sub="Productos mencionados en las conversaciones">
        <Bars rows={kn(t.interest)} color="var(--s2)" labelW={200} />
      </Card>
      <Card title="Top 10: productos en carritos" sub="Agregados al carrito en el periodo">
        <Bars
          rows={t.carts.map((x) => ({
            k: x.k,
            n: x.n,
            tip: `${x.k}: ${fmt(x.n)} conversaciones · ${fmt(x.qty)} unidades`,
          }))}
          color="var(--s3)"
          labelW={220}
          empty="Ningún carrito en el periodo."
        />
      </Card>
    </div>
  );
}
