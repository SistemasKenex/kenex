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
import { AI_OUTCOME_LABEL, brandLabel, CHANNEL_LABEL, handoffReasonLabel, intentLabel, VERTICAL_SHORT } from '@/lib/labels';
import type { AiOutcome, Analytics, AnalyticsAdvisor, AnalyticsDigest, AnalyticsKN, ChannelKind, KbGap, KbGapInsight, Vertical } from '@/lib/types';
import { fetchAdvisorDays, fetchDigestRecipients, fetchDigests, fetchKbGaps, fetchLastGapInsight, runDigest, runGapInsight, saveDigestRecipients } from '@/lib/data/analytics';
import { buildXlsx, downloadBlob, type Cell } from '@/lib/xlsx';
import { errMsg } from '@/lib/format';
import Link from 'next/link';
import { useToast } from '../ui';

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

const verticalLabel = (k: string) => (k === 'sin_tema' ? 'Sin tema aún' : (VERTICAL_SHORT[k as Vertical] ?? k));
const channelLabel = (k: string) => CHANNEL_LABEL[k as ChannelKind] ?? k;
const DOW = ['Lun', 'Mar', 'Mié', 'Jue', 'Vie', 'Sáb', 'Dom'];

// ───────────────────────── tabs ─────────────────────────
type Tab = 'resumen' | 'ia' | 'asesores' | 'turnos' | 'tiempos' | 'ventas' | 'postventa' | 'satisfaccion' | 'temas' | 'sinrespuesta' | 'semanal';
const TABS: { key: Tab; label: string }[] = [
  { key: 'resumen', label: 'Resumen' },
  { key: 'ia', label: 'Agente IA' },
  { key: 'asesores', label: 'Asesores' },
  { key: 'turnos', label: 'Turnos' },
  { key: 'tiempos', label: 'Tiempos' },
  { key: 'ventas', label: 'Ventas' },
  { key: 'postventa', label: 'Postventa y garantías' },
  { key: 'satisfaccion', label: 'Satisfacción' },
  { key: 'temas', label: 'Temas y productos' },
  { key: 'sinrespuesta', label: 'Sin respuesta' },
  { key: 'semanal', label: 'Resumen semanal' },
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
  const q = useAsync(() => fetchAnalytics(s.country, s.brand, r.from, r.to), [s.country, s.brand, r.from, r.to], null, s.can('analitica'));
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
        <div className="row" style={{ gap: 8 }}>
          <button className="btn sm" onClick={() => a && exportAnalytics(a, s.brand)} disabled={!a} title="Descarga todo el periodo en un Excel con una hoja por sección">
            <Icon name="download" size="sm" /> Exportar a Excel
          </button>
          <button className="iconbtn" onClick={q.reload} aria-label="Actualizar analítica">
            <Icon name="refresh" size="sm" />
          </button>
        </div>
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

      {!s.can('analitica') ? <Empty icon="chart" title="Tu rol no incluye la analítica" /> : null}
      {q.error ? <ErrorState error={`No se pudo calcular la analítica: ${q.error}`} onRetry={q.reload} /> : null}
      {q.loading && !a ? <Loading /> : null}
      {a ? (
        <div className={q.loading ? 'an-body busy' : 'an-body'}>
          {tab === 'resumen' ? <Resumen a={a} /> : null}
          {tab === 'ia' ? <AgenteIA a={a} /> : null}
          {tab === 'asesores' ? <Asesores a={a} /> : null}
          {tab === 'turnos' ? <Turnos a={a} /> : null}
          {tab === 'tiempos' ? <Tiempos a={a} /> : null}
          {tab === 'ventas' ? <Ventas a={a} /> : null}
          {tab === 'postventa' ? <Postventa a={a} /> : null}
          {tab === 'satisfaccion' ? <Satisfaccion a={a} /> : null}
          {tab === 'temas' ? <Temas a={a} /> : null}
          {tab === 'sinrespuesta' ? <SinRespuesta a={a} /> : null}
          {tab === 'semanal' ? <Semanal /> : null}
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
        <Tile k="Pedidos" v={fmt(k.orders)} sub={`${money(k.orders_usd)} en Odoo, asignados o detectados`} delta={<Delta cur={k.orders_usd} prev={p.orders_usd} days={d} />} />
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
        {/* PEN-15672: how the period's conversations split between Nova alone and the team, next to the per-advisor table */}
        <Tile
          k="Conversaciones que entraron"
          v={fmt(a.kpis.convs)}
          sub={`${fmt(a.kpis.ai_only)} solo con Nova · ${fmt(Math.max(0, a.kpis.convs - a.kpis.ai_only))} pasaron a un asesor`}
          delta={<Delta cur={a.kpis.convs} prev={a.prev.convs} days={a.days_n} />}
          title="Conversaciones nuevas del periodo: las que Nova atendió sola (sin traspaso ni mensaje de un asesor) y las que llegaron a una persona"
        />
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
      <AtencionPorDia a={a} />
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

// Gabriel, 11-dic: «cuánto logra atender el asesor por día, y cuánto deja de atender ese mismo día que le llegó» (0565).
function AtencionPorDia({ a }: { a: Analytics }) {
  const s = useSession();
  const q = useAsync(() => fetchAdvisorDays(s.country, s.brand, a.from, a.to), [s.country, s.brand, a.from, a.to], []);
  const days = useMemo(() => {
    const out: string[] = [];
    for (let d = a.from; d <= a.to && out.length < 400; d = addDays(d, 1)) out.push(d);
    return out;
  }, [a.from, a.to]);
  const showDays = days.length <= 14;
  const rows = q.data ?? [];
  const tot = rows.reduce((t, r) => ({ received: t.received + r.received, unattended: t.unattended + r.unattended, moved: t.moved + r.moved }), { received: 0, unattended: 0, moved: 0 });
  return (
    <Card
      title="Atención por día"
      sub={
        <>
          <b>Atendidas</b>: conversaciones en las que el asesor escribió ese día. <b>Sin atender el mismo día</b>: le llegaron ese día y no les escribió antes de que
          terminara el día (incluye las que el reparto pasó a otra persona).
          {tot.received ? ` En el periodo quedaron ${fmt(tot.unattended)} de ${fmt(tot.received)} recibidas (${pctTxt(pct(tot.unattended, tot.received))}); ${fmt(tot.moved)} pasaron a otro asesor.` : ''}
        </>
      }
    >
      {q.error ? (
        <ErrorState error={q.error} onRetry={q.reload} />
      ) : q.loading && !rows.length ? (
        <Loading />
      ) : rows.length ? (
        <div className="tbl-wrap">
          <table className="t an-t an-days">
            <thead>
              <tr>
                <th>Asesor</th>
                <th className="r" title="Promedio de conversaciones atendidas en los días en que escribió">
                  Atiende por día
                </th>
                <th className="r" title="Conversaciones en las que escribió en el periodo, sumando cada día">
                  Atendidas
                </th>
                <th className="r" title="Conversaciones que el reparto le asignó (una por día)">
                  Recibidas
                </th>
                <th className="r" title="De las recibidas, las que no atendió el mismo día que le llegaron">
                  Sin atender el mismo día
                </th>
                <th className="r" title="De las que no atendió, las que el reparto le dio a otra persona ese mismo día">
                  Pasaron a otro
                </th>
                {showDays
                  ? days.map((d) => (
                      <th key={d} className="r" title="Atendidas ese día · sin atender de las que le llegaron ese día">
                        {dayLabel(d)}
                      </th>
                    ))
                  : null}
              </tr>
            </thead>
            <tbody>
              {rows.map((r) => {
                const byDay = new Map(r.days.map((c) => [c.d, c]));
                return (
                  <tr key={r.user_id}>
                    <td>
                      <b>{r.name}</b>
                      <div className="faint">{fmt(r.days_active)} {r.days_active === 1 ? 'día' : 'días'} con atención</div>
                    </td>
                    <td className="r tnum">
                      <b>{r.days_active ? fmt(r.attended / r.days_active, r.attended / r.days_active < 10 ? 1 : 0) : '—'}</b>
                    </td>
                    <td className="r tnum">{fmt(r.attended)}</td>
                    <td className="r tnum">{fmt(r.received)}</td>
                    <td className="r tnum">
                      {r.unattended ? (
                        <>
                          <span style={{ color: 'var(--warn)', fontWeight: 600 }}>{fmt(r.unattended)}</span>
                          <div className="faint">{pctTxt(pct(r.unattended, r.received))}</div>
                        </>
                      ) : (
                        '0'
                      )}
                    </td>
                    <td className="r tnum">{r.moved ? fmt(r.moved) : '—'}</td>
                    {showDays
                      ? days.map((d) => {
                          const c = byDay.get(d);
                          return (
                            <td key={d} className="r tnum">
                              {c && (c.attended || c.received) ? (
                                <>
                                  {c.attended ? <b>{fmt(c.attended)}</b> : <span className="faint">0</span>}
                                  {c.unattended ? <div style={{ color: 'var(--warn)', fontSize: 11 }}>{fmt(c.unattended)} sin atender</div> : null}
                                </>
                              ) : (
                                <span className="faint">—</span>
                              )}
                            </td>
                          );
                        })
                      : null}
                  </tr>
                );
              })}
            </tbody>
          </table>
          {!showDays ? <div className="faint" style={{ marginTop: 8 }}>Elige un periodo de 14 días o menos para ver cada día.</div> : null}
        </div>
      ) : (
        <div className="faint an-empty">Ningún asesor recibió ni atendió conversaciones en el periodo.</div>
      )}
    </Card>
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
          sub={s.orders ? 'por pedido' : s.won && Number(s.won_usd) ? 'por venta ganada' : 'sin montos en el periodo'}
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
        Pedidos: los que un asesor asignó a la conversación desde la ficha (buscador de Odoo) y los que el sistema detecta solo cada 30 minutos: pedidos de Odoo
        hechos hasta 7 días después de un link de compra, con el mismo teléfono, correo o cédula del cliente, o con el número de orden que dio en el chat
        {s.orders_auto ? ` (${fmt(s.orders_auto)} detectados así en el periodo)` : ''}. Las órdenes que el cliente solo consultó (estado, factura) no cuentan como venta: están en
        Postventa. Montos en Bs. convertidos a la tasa BCV del día de la asignación. Venta ganada: la conversación pasó a la etapa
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
  const so = a.service_orders ?? { n: 0, convs: 0 };
  const consultas = (
    <div className="an-tiles">
      <Tile k="Órdenes consultadas" v={fmt(so.n)} sub={`${fmt(so.convs)} conversaciones en las que el cliente preguntó por su orden con el número`} />
    </div>
  );
  if (!a.service.length)
    return (
      <>
        {consultas}
        <Empty icon="truck" title="Sin embudos de postventa ni garantías activos" />
      </>
    );
  return (
    <>
    {consultas}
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
    </>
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

// ───────────────────────── Turnos (0455) ─────────────────────────
/** 24 hourly groups, one bar per series, one y-scale (same unit across series). */
function HourBars({ series, fmtV = (n: number) => fmt(n, n % 1 ? 1 : 0), label }: { series: { key: string; label: string; color: string; values: (number | null)[] }[]; fmtV?: (n: number) => string; label: string }) {
  const W = 1100,
    H = 150,
    padL = 34,
    padB = 20,
    padT = 6;
  const max = Math.max(0, ...series.flatMap((s) => s.values.map((v) => v ?? 0)));
  const top = niceCeil(max || 1);
  const cw = (W - padL) / 24;
  const gw = Math.min(30, cw * 0.78);
  const bw = Math.max(2, (gw - (series.length - 1) * 2) / series.length);
  const ih = H - padB - padT;
  const y = (v: number) => padT + ih - (v / top) * ih;
  return (
    <div className="chart">
      {series.length > 1 ? (
        <div className="an-legend">
          {series.map((s) => (
            <span key={s.key}>
              <i style={{ background: s.color }} /> {s.label}
            </span>
          ))}
        </div>
      ) : null}
      <svg viewBox={`0 0 ${W} ${H}`} role="img" aria-label={label}>
        <g className="grid">
          {[0, top / 2, top].map((t) => (
            <g key={t}>
              <line x1={padL} x2={W} y1={y(t)} y2={y(t)} />
              <text x={padL - 6} y={y(t) + 4} textAnchor="end">
                {max > 0 ? fmtV(t) : t === 0 ? '0' : ''}
              </text>
            </g>
          ))}
        </g>
        {Array.from({ length: 24 }, (_, h) => {
          const x0 = padL + h * cw + (cw - gw) / 2;
          const tip = `${h}:00–${h + 1}:00 · ` + series.map((s) => `${s.label}: ${s.values[h] == null ? '—' : fmtV(Number(s.values[h]))}`).join(' · ');
          return (
            <g key={h}>
              <rect x={padL + h * cw} y={padT} width={cw} height={ih} fill="transparent">
                <title>{tip}</title>
              </rect>
              {series.map((s, i) => {
                const v = Number(s.values[h] ?? 0);
                if (v <= 0) return null;
                const hh = Math.max(1.5, (v / top) * ih);
                return <rect key={s.key} x={x0 + i * (bw + 2)} y={padT + ih - hh} width={bw} height={hh} rx={2} fill={s.color} pointerEvents="none" />;
              })}
              {h % 2 === 0 ? (
                <text x={padL + h * cw + cw / 2} y={H - 5} textAnchor="middle">
                  {h}
                </text>
              ) : null}
            </g>
          );
        })}
      </svg>
    </div>
  );
}

function Turnos({ a }: { a: Analytics }) {
  const [table, setTable] = useState(false);
  const st = a.staffing;
  const activeDays = Math.max(1, (a.daily ?? []).filter((d) => d.convs > 0).length);
  const pDays = st.presence_days;
  const rows = st.hours.map((x) => ({
    h: x.h,
    inbound: x.inbound / activeDays,
    handoffs: x.handoffs / activeDays,
    writers: x.writers / activeDays,
    online: pDays ? x.online / pDays : null,
  }));
  const peak = [...rows].sort((p, q) => q.handoffs - p.handoffs)[0];
  // uncovered: people are needed (handoffs) but nobody is connected (or, without presence history, nobody wrote)
  const uncovered = rows.filter((r) => r.handoffs > 0 && (r.online != null ? r.online < 0.5 : r.writers < 0.5));
  const since = st.presence_since ? new Date(st.presence_since).toLocaleString('es-VE', { timeZone: a.tz, day: 'numeric', month: 'short', hour: 'numeric', minute: '2-digit' }) : null;
  return (
    <>
      <div className="an-tiles">
        <Tile k="Hora pico de traspasos" v={peak && peak.handoffs > 0 ? `${peak.h}:00` : '—'} sub={peak && peak.handoffs > 0 ? `${fmt(peak.handoffs, 1)} traspasos por día en esa hora` : 'Sin traspasos en el periodo'} />
        <Tile
          k="Horas sin cobertura"
          v={fmt(uncovered.length)}
          sub={
            uncovered.length
              ? `con traspasos y sin asesor ${pDays ? 'conectado' : 'escribiendo'}: ${uncovered
                  .map((r) => `${r.h}:00`)
                  .slice(0, 6)
                  .join(', ')}${uncovered.length > 6 ? '…' : ''}`
              : 'Todas las horas con traspasos tuvieron asesor'
          }
          tone={uncovered.length ? 'warn' : undefined}
        />
        <Tile k="Días con actividad" v={fmt(activeDays)} sub="los promedios por hora se dividen entre estos días" />
        <Tile k="Conexión registrada desde" v={since ?? '—'} sub={pDays ? `${fmt(pDays)} ${pDays === 1 ? 'día' : 'días'} con registro en el periodo` : st.presence_since ? 'Ningún asesor se ha conectado en el periodo desde entonces: se muestra quién escribió' : 'Aún sin registro: se muestra quién escribió'} />
      </div>
      <Card title="Demanda y asesores por hora" sub="Promedio por día. Traspasos = conversaciones que necesitan a una persona." action={<TableToggle on={table} set={setTable} />}>
        {table ? (
          <div className="tbl-wrap" style={{ maxHeight: 440 }}>
            <table className="t an-t">
              <thead>
                <tr>
                  <th>Hora</th>
                  <th className="r">Mensajes de clientes</th>
                  <th className="r">Traspasos</th>
                  <th className="r">Asesores conectados</th>
                  <th className="r">Asesores que escribieron</th>
                  <th className="r">Traspasos por asesor</th>
                </tr>
              </thead>
              <tbody>
                {rows.map((r) => {
                  const staff = r.online ?? r.writers;
                  return (
                    <tr key={r.h} className={uncovered.includes(r) ? 'an-warnrow' : ''} style={{ cursor: 'default' }}>
                      <td>
                        {r.h}:00–{r.h + 1}:00
                      </td>
                      <td className="r tnum">{fmt(r.inbound, 1)}</td>
                      <td className="r tnum">{fmt(r.handoffs, 1)}</td>
                      <td className="r tnum">{r.online == null ? '—' : fmt(r.online, 1)}</td>
                      <td className="r tnum">{fmt(r.writers, 1)}</td>
                      <td className="r tnum">{r.handoffs ? (staff > 0 ? fmt(r.handoffs / staff, 1) : 'sin asesor') : '—'}</td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        ) : (
          <>
            <h4 className="an-h4">Traspasos por hora</h4>
            <HourBars label="Traspasos por hora, promedio por día" series={[{ key: 'handoffs', label: 'Traspasos', color: 'var(--s2)', values: rows.map((r) => r.handoffs) }]} />
            <h4 className="an-h4">Asesores por hora</h4>
            <HourBars
              label="Asesores conectados y que escribieron, por hora"
              series={[
                ...(pDays ? [{ key: 'online', label: 'Conectados (promedio)', color: 'var(--s1)', values: rows.map((r) => r.online) }] : []),
                { key: 'writers', label: 'Escribieron a clientes (promedio)', color: 'var(--s3)', values: rows.map((r) => r.writers) },
              ]}
            />
          </>
        )}
      </Card>
      <p className="faint an-note">
        La conexión de los asesores se registra cada 5 minutos desde el 6-dic (antes solo se sabía quién estaba conectado en ese momento). Cuenta a los asesores y supervisores del país; las cuentas de prueba no cuentan. «Escribieron» = asesores que mandaron al menos un mensaje a un cliente en esa hora.
      </p>
    </>
  );
}

// ───────────────────────── Sin respuesta (0455) ─────────────────────────
const GAP_KIND: Record<KbGap['kind'], { label: string; pill: string }> = {
  traspaso: { label: 'Traspaso por falta de información', pill: 'warn' },
  catalogo: { label: 'Producto no encontrado', pill: 'info' },
  kb: { label: 'Sin resultado en la base', pill: 'line' },
  sin_dato: { label: 'Nova no tenía el dato', pill: 'bad' },
};
const GAP_KINDS = Object.keys(GAP_KIND) as KbGap['kind'][];
const dt = (s: string, tz: string) => new Date(s).toLocaleString('es-VE', { timeZone: tz, day: 'numeric', month: 'short', hour: 'numeric', minute: '2-digit' });

function SinRespuesta({ a }: { a: Analytics }) {
  const s = useSession();
  const toast = useToast();
  const gaps = useAsync(() => fetchKbGaps(s.country, s.brand, a.from, a.to), [s.country, s.brand, a.from, a.to], []);
  const last = useAsync(() => fetchLastGapInsight(s.country, s.brand, a.from, a.to), [s.country, s.brand, a.from, a.to], null);
  const [busy, setBusy] = useState(false);
  const [fresh, setFresh] = useState<KbGapInsight | null>(null);
  const [kind, setKind] = useState<KbGap['kind'] | 'all'>('all');
  const ins = fresh ?? last.data;
  const list = gaps.data ?? [];
  const byNumber = new Map(list.map((g) => [g.number, g.conversation_id]));
  async function group() {
    setBusy(true);
    try {
      setFresh(await runGapInsight(s.country, s.brand, a.from, a.to));
      toast('Listo: casos agrupados por tema');
    } catch (e) {
      toast(errMsg(e), 'err');
    } finally {
      setBusy(false);
    }
  }
  const shown = kind === 'all' ? list : list.filter((g) => g.kind === kind);
  return (
    <>
      <div className="an-tiles">
        <Tile k="Casos en el periodo" v={fmt(list.length)} sub="preguntas que Nova no pudo responder bien" />
        {GAP_KINDS.map((k) => (
          <Tile key={k} k={GAP_KIND[k].label} v={fmt(list.filter((g) => g.kind === k).length)} />
        ))}
      </div>
      <Card
        title="Qué falta en la base de conocimiento"
        sub={ins ? `Agrupado con IA el ${dt(ins.created_at, a.tz)} sobre ${fmt(ins.n_items)} casos` : 'Agrupa los casos del periodo por tema para cargarlos a la base de conocimiento'}
        action={
          <button className="btn sm pri" onClick={group} disabled={busy || list.length < 3} title={list.length < 3 ? 'Hacen falta al menos 3 casos' : undefined}>
            <Icon name="spark" size="sm" /> {busy ? 'Agrupando…' : ins ? 'Volver a agrupar' : 'Agrupar con IA'}
          </button>
        }
      >
        {ins ? (
          <>
            <p style={{ fontSize: 13, margin: '0 0 10px' }}>{ins.result.resumen}</p>
            {ins.result.temas.length ? (
              <div className="tbl-wrap">
                <table className="t an-t an-wrap">
                  <thead>
                    <tr>
                      <th>Tema</th>
                      <th className="r">Veces</th>
                      <th>Lo que preguntan</th>
                      <th>Qué documentar</th>
                      <th>Ver</th>
                    </tr>
                  </thead>
                  <tbody>
                    {ins.result.temas.map((t) => (
                      <tr key={t.tema} style={{ cursor: 'default' }}>
                        <td>
                          <b>{t.tema}</b>
                        </td>
                        <td className="r tnum">{fmt(t.veces)}</td>
                        <td className="faint">{t.ejemplos.map((e) => `«${e}»`).join(' ')}</td>
                        <td>{t.que_documentar}</td>
                        <td style={{ whiteSpace: 'nowrap' }}>
                          {t.conversaciones.slice(0, 3).map((n) => {
                            const id = byNumber.get(n);
                            return id ? (
                              <Link key={n} href={`/inbox?c=${id}`} className="an-convlink">
                                #{n}
                              </Link>
                            ) : (
                              <span key={n} className="faint an-convlink">
                                #{n}
                              </span>
                            );
                          })}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            ) : null}
            {ins.result.productos_pedidos.length ? (
              <>
                <h4 className="an-h4">Productos que piden y el catálogo no encontró</h4>
                <Bars rows={ins.result.productos_pedidos.map((p) => ({ k: p.producto, n: p.veces }))} color="var(--s2)" labelW={260} />
              </>
            ) : null}
          </>
        ) : last.loading ? (
          <Loading inline />
        ) : (
          <div className="faint an-empty">Todavía no se agrupó este periodo.</div>
        )}
      </Card>
      <Card
        title="Casos"
        sub="La pregunta del cliente y lo que pasó. Abre la conversación para ver el contexto."
        action={
          <select className="sel" value={kind} onChange={(e) => setKind(e.target.value as KbGap['kind'] | 'all')} aria-label="Tipo de caso" style={{ height: 28 }}>
            <option value="all">Todos los tipos</option>
            {GAP_KINDS.map((k) => (
              <option key={k} value={k}>
                {GAP_KIND[k].label}
              </option>
            ))}
          </select>
        }
      >
        {gaps.error ? <ErrorState compact error={gaps.error} onRetry={gaps.reload} /> : null}
        {gaps.loading && !gaps.data ? <Loading inline /> : null}
        {shown.length ? (
          <div className="tbl-wrap" style={{ maxHeight: 520 }}>
            <table className="t an-t an-wrap">
              <thead>
                <tr>
                  <th>Fecha</th>
                  <th>Tipo</th>
                  <th>Pregunta del cliente</th>
                  <th>Detalle</th>
                  <th>Conversación</th>
                </tr>
              </thead>
              <tbody>
                {shown.map((g, i) => (
                  <tr key={`${g.conversation_id}-${g.at}-${i}`} style={{ cursor: 'default' }}>
                    <td className="tnum" style={{ whiteSpace: 'nowrap' }}>
                      {dt(g.at, a.tz)}
                    </td>
                    <td>
                      <span className={`pill ${GAP_KIND[g.kind].pill}`}>{GAP_KIND[g.kind].label}</span>
                    </td>
                    <td>{g.question ?? '—'}</td>
                    <td className="faint">{g.kind === 'catalogo' || g.kind === 'kb' ? `Buscó: «${g.detail ?? ''}»` : (g.detail ?? '—')}</td>
                    <td style={{ whiteSpace: 'nowrap' }}>
                      <Link href={`/inbox?c=${g.conversation_id}`} className="an-convlink">
                        #{g.number}
                      </Link>
                      {g.brand ? <span className="faint"> · {brandLabel(g.brand)}</span> : null}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        ) : !gaps.loading ? (
          <div className="faint an-empty">Sin casos en el periodo.</div>
        ) : null}
      </Card>
    </>
  );
}

// ───────────────────────── Resumen semanal (0455) ─────────────────────────
const EMAIL_STATUS: Record<string, string> = {
  sent: 'enviado por correo',
  not_requested: 'sin envío por correo',
  no_recipients: 'sin destinatarios configurados',
  not_configured: 'correo sin configurar en el servidor',
  sender_unverified: 'correo pendiente: falta verificar el dominio del remitente',
};
const emailStatus = (s: string | null) => (s ? (EMAIL_STATUS[s] ?? (s.startsWith('parcial') ? 'enviado a una parte de los destinatarios' : `correo con error (${s.replace(/^error: /, '')})`)) : 'sin envío por correo');

function Semanal() {
  const s = useSession();
  const toast = useToast();
  const list = useAsync(() => fetchDigests(s.country), [s.country], []);
  const recips = useAsync(() => fetchDigestRecipients(s.country), [s.country], []);
  const [sel, setSel] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [sendMail, setSendMail] = useState(false);
  const [edit, setEdit] = useState<string | null>(null);
  const digests = list.data ?? [];
  const d: AnalyticsDigest | undefined = digests.find((x) => x.id === sel) ?? digests[0];
  async function generate() {
    setBusy(true);
    try {
      const r = await runDigest(s.country, '', '', sendMail);
      toast(sendMail ? `Resumen generado · ${emailStatus(r.email_status)}` : 'Resumen generado');
      setSel(r.id);
      list.reload();
    } catch (e) {
      toast(errMsg(e), 'err');
    } finally {
      setBusy(false);
    }
  }
  async function saveRecips() {
    const emails = (edit ?? '')
      .split(/[\s,;]+/)
      .map((x) => x.trim().toLowerCase())
      .filter(Boolean);
    const bad = emails.find((e) => !/^[^@\s]+@[^@\s]+\.[a-z]{2,}$/i.test(e));
    if (bad) return toast(`Correo no válido: ${bad}`, 'err');
    try {
      await saveDigestRecipients(s.country, [...new Set(emails)]);
      toast('Destinatarios guardados');
      setEdit(null);
      recips.reload();
    } catch (e) {
      toast(`${errMsg(e)} (solo el administrador de la plataforma cambia esta lista)`, 'err');
    }
  }
  const k = d?.data?.kpis;
  return (
    <>
      <div className="an-bar">
        <button className="btn sm pri" onClick={generate} disabled={busy}>
          <Icon name="spark" size="sm" /> {busy ? 'Generando…' : 'Generar ahora (últimos 7 días)'}
        </button>
        <label className="row" style={{ gap: 6, fontSize: 12.5 }}>
          <input type="checkbox" checked={sendMail} onChange={(e) => setSendMail(e.target.checked)} /> enviarlo también por correo
        </label>
        <span className="faint" style={{ fontSize: 12 }}>
          Se genera solo cada lunes a las 8:00 a. m. con la semana anterior (lunes a domingo).
        </span>
      </div>
      {list.error ? <ErrorState compact error={list.error} onRetry={list.reload} /> : null}
      {list.loading && !list.data ? <Loading inline /> : null}
      {d ? (
        <div className="an-grid an-sem">
          <Card
            title={d.narrative?.titular ?? `Semana del ${dayLabel(d.date_from)} al ${dayLabel(d.date_to)}`}
            sub={`Del ${dayLabel(d.date_from)} al ${dayLabel(d.date_to)} · ${d.created_by ? 'generado a mano' : 'automático'} · ${emailStatus(d.email_status)}${d.emailed_to?.length ? ` (${d.emailed_to.join(', ')})` : ''}`}
          >
            {k ? (
              <div className="an-tiles" style={{ marginBottom: 10 }}>
                <Tile k="Conversaciones" v={fmt(k.convs)} />
                <Tile k="Solo Nova" v={pctTxt(pct(k.ai_only, k.convs))} />
                <Tile k="1.ª respuesta humana" v={dur(k.human_first_p50)} />
                <Tile k="Ventas" v={fmt(k.won)} sub={money(k.won_usd)} />
                <Tile k="Pedidos" v={fmt(k.orders)} sub={money(k.orders_usd)} />
                <Tile k="NPS" v={k.nps == null ? '—' : fmt(k.nps)} />
              </div>
            ) : null}
            {d.narrative ? (
              <>
                <p style={{ fontSize: 13.5, lineHeight: 1.55, margin: '0 0 8px' }}>{d.narrative.resumen}</p>
                <div className="an-digest">
                  <DigestList title="Lo que salió bien" items={d.narrative.destacados} tone="good" />
                  <DigestList title="Lo que pide atención" items={d.narrative.alertas} tone="bad" />
                  <DigestList title="Recomendaciones" items={d.narrative.recomendaciones} tone="" />
                </div>
                <p className="faint" style={{ fontSize: 11.5, margin: '10px 0 0' }}>
                  Texto redactado con IA a partir de las cifras de la semana. Las cifras exactas están en las otras pestañas.
                </p>
              </>
            ) : (
              <div className="faint an-empty">Esa semana no tuvo conversaciones: no hay texto.</div>
            )}
          </Card>
          <div className="an-side">
            <Card title="Resúmenes anteriores">
              {digests.map((x) => (
                <button key={x.id} className={`an-dig${x.id === d.id ? ' on' : ''}`} onClick={() => setSel(x.id)}>
                  <b>
                    {dayLabel(x.date_from)} al {dayLabel(x.date_to)}
                  </b>
                  <span className="faint">
                    {x.created_by ? 'a mano' : 'automático'} · {new Date(x.created_at).toLocaleDateString('es-VE', { day: 'numeric', month: 'short' })}
                  </span>
                </button>
              ))}
            </Card>
            <Recipients s={s} recips={recips.data ?? []} edit={edit} setEdit={setEdit} save={saveRecips} />
          </div>
        </div>
      ) : !list.loading ? (
        <>
          <Empty icon="cal" title="Todavía no hay resúmenes">
            El primero se genera el lunes a las 8:00 a. m. También puedes generarlo ahora.
          </Empty>
          <div style={{ maxWidth: 420 }}>
            <Recipients s={s} recips={recips.data ?? []} edit={edit} setEdit={setEdit} save={saveRecips} />
          </div>
        </>
      ) : null}
    </>
  );
}
function Recipients({ s, recips, edit, setEdit, save }: { s: { isAdmin: boolean }; recips: string[]; edit: string | null; setEdit: (v: string | null) => void; save: () => void }) {
  return (
    <Card title="Destinatarios del correo" sub="Reciben el resumen de cada lunes">
      {edit == null ? (
        <>
          {recips.length ? (
            <ul className="an-recips">
              {recips.map((e) => (
                <li key={e}>{e}</li>
              ))}
            </ul>
          ) : (
            <div className="faint an-empty">Nadie todavía.</div>
          )}
          {s.isAdmin ? (
            <button className="btn xs" onClick={() => setEdit(recips.join(', '))}>
              Editar
            </button>
          ) : null}
        </>
      ) : (
        <>
          <textarea className="inp" rows={3} value={edit} onChange={(e) => setEdit(e.target.value)} placeholder="gerencia@empresa.com, otro@empresa.com" style={{ width: '100%', height: 'auto', padding: 8 }} />
          <div className="row" style={{ gap: 6, marginTop: 6 }}>
            <button className="btn xs pri" onClick={save}>
              Guardar
            </button>
            <button className="btn xs" onClick={() => setEdit(null)}>
              Cancelar
            </button>
          </div>
        </>
      )}
      <p className="faint" style={{ fontSize: 11.5, margin: '8px 0 0' }}>
        El correo sale cuando el dominio del remitente esté verificado. Mientras tanto, el resumen queda aquí.
      </p>
    </Card>
  );
}
function DigestList({ title, items, tone }: { title: string; items: string[]; tone: string }) {
  if (!items?.length) return null;
  return (
    <div className={`an-dl-box${tone ? ` ${tone}` : ''}`}>
      <h4>{title}</h4>
      <ul>
        {items.map((x) => (
          <li key={x}>{x}</li>
        ))}
      </ul>
    </div>
  );
}

// ───────────────────────── Exportar a Excel ─────────────────────────
function exportAnalytics(a: Analytics, brand: string) {
  const k = a.kpis,
    p = a.prev;
  const n = (v: number | null | undefined, d = 2) => (v == null ? null : Math.round(Number(v) * 10 ** d) / 10 ** d);
  const min = (s: number | null | undefined) => (s == null ? null : n(Number(s) / 60, 1));
  const t = a.times;
  const sheets: { name: string; rows: Cell[][]; widths?: number[] }[] = [
    {
      name: 'Resumen',
      rows: [
        ['Indicador', 'Periodo', 'Periodo anterior'],
        ['Conversaciones', k.convs, p.convs],
        ['Clientes', k.contacts, p.contacts],
        ['Clientes nuevos', k.contacts_new, p.contacts_new],
        ['Mensajes de clientes', k.inbound, p.inbound],
        ['Resueltas solo por Nova', k.ai_only, p.ai_only],
        ['% solo Nova', n(pct(k.ai_only, k.convs), 1), n(pct(p.ai_only, p.convs), 1)],
        ['Pasaron a un asesor', k.handed, p.handed],
        ['Traspasos', k.handoffs, p.handoffs],
        ['Traspasos atendidos', k.handoffs_answered, p.handoffs_answered],
        ['1.ª respuesta de Nova (s, mediana)', n(k.first_resp_p50, 1), n(p.first_resp_p50, 1)],
        ['1.ª respuesta humana tras traspaso (min, mediana)', min(k.human_first_p50), min(p.human_first_p50)],
        ['Resolución (min, mediana)', min(k.resolution_p50), min(p.resolution_p50)],
        ['Resueltas', k.resolved, p.resolved],
        ['Ventas ganadas', k.won, p.won],
        ['Monto ganado (USD)', n(k.won_usd), n(p.won_usd)],
        ['Links de compra', k.links, p.links],
        ['Monto de links (USD)', n(k.links_usd), n(p.links_usd)],
        ['Pedidos (asignados o detectados)', k.orders, p.orders],
        ['Monto de pedidos (USD)', n(k.orders_usd), n(p.orders_usd)],
        ['Costo IA (USD)', n(k.ai_cost, 4), n(p.ai_cost, 4)],
        ['Encuestas respondidas', k.csat_n, p.csat_n],
        ['Promedio encuesta', n(k.csat_avg, 1), n(p.csat_avg, 1)],
        ['NPS', k.nps, p.nps],
        ['Órdenes consultadas por clientes (postventa)', a.service_orders?.n ?? null, null],
        ['Casos que Nova no supo responder', a.gaps_n ?? null, null],
        [],
        [`Periodo: ${a.from} a ${a.to} · ${brand === 'all' ? 'ambas marcas' : brandLabel(brand)} · horas de ${a.tz} · sin conversaciones de prueba`],
      ],
      widths: [48, 14, 18],
    },
    {
      name: 'Día a día',
      rows: [['Día', 'Conversaciones', 'Solo Nova', 'Traspasos', 'Ventas', 'Links'], ...a.daily.map((d) => [d.d, d.convs, d.ai_only, d.handoffs, d.won, d.links])],
      widths: [12, 15, 11, 11, 9, 8],
    },
    {
      name: 'Horas pico',
      rows: [['Día', 'Hora', 'Mensajes de clientes'], ...[...a.heat].sort((x, y) => x.dow - y.dow || x.h - y.h).map((h) => [DOW[h.dow - 1] ?? h.dow, h.h, h.n])],
      widths: [8, 8, 20],
    },
    {
      name: 'Entrada',
      rows: [
        ['Dimensión', 'Valor', 'Conversaciones', 'Solo Nova'],
        ...a.by_channel.map((x) => ['Canal', channelLabel(x.k), x.n, x.ai_only]),
        ...a.by_brand.map((x) => ['Marca', brandLabel(x.k), x.n, null]),
        ...a.by_vertical.map((x) => ['Tema', verticalLabel(x.k), x.n, null]),
        ...a.topics.intents.map((x) => ['Intención', intentLabel(x.k), x.n, null]),
      ],
      widths: [12, 30, 15, 11],
    },
    {
      name: 'Agente IA',
      rows: [
        ['Concepto', 'Detalle', 'Valor'],
        ['Turnos', null, a.ai.turns],
        ['Mensajes enviados', null, a.ai.msgs],
        ['Costo (USD)', null, n(a.ai.cost, 4)],
        ['Tiempo por turno, mediana (s)', null, a.ai.latency_p50 == null ? null : n(Number(a.ai.latency_p50) / 1000, 1)],
        ['1.ª respuesta, mediana (s)', null, n(a.ai.first_p50, 1)],
        ...a.ai.outcomes.map((o) => ['Resultado del turno', AI_OUTCOME_LABEL[o.k as AiOutcome] ?? o.k, o.n]),
        ...a.handoff_reasons.map((o) => ['Motivo de traspaso', handoffReasonLabel(o.k) || o.k, o.n]),
      ],
      widths: [28, 36, 10],
    },
    {
      name: 'Asesores',
      rows: [
        ['Asesor', 'Recibidas', 'Atendidas', 'Mensajes', '1.ª resp. tras traspaso (min)', 'Respuesta (min)', 'Resueltas', 'Abiertas ahora', 'Ventas', 'Monto (USD)', 'Pedidos', 'Encuestas', 'Promedio encuesta'],
        ...a.advisors.map((x) => [x.name, x.assigned, x.attended, x.msgs, min(x.first_p50), min(x.reply_p50), x.resolved, x.open_now, x.won, n(x.won_usd), x.orders, x.csat_n, n(x.csat_avg, 1)]),
      ],
      widths: [24, 10, 10, 10, 16, 14, 10, 12, 8, 12, 9, 10, 12],
    },
    {
      name: 'Tiempos',
      rows: [
        ['Indicador', 'Mediana (min)', 'p90 (min)'],
        ['1.ª respuesta humana tras traspaso', min(t.human_first_p50), min(t.human_first_p90)],
        ['Respuesta del asesor', min(t.reply_p50), min(t.reply_p90)],
        ['Resolución', min(t.resolution_p50), min(t.resolution_p90)],
        [],
        ['Traspasos', t.handoffs],
        ['Atendidos', t.handoffs_answered],
        ['Dentro del SLA', t.handoffs_in_sla],
      ],
      widths: [36, 14, 12],
    },
    {
      name: 'Turnos',
      rows: [
        ['Hora', 'Mensajes de clientes (total)', 'Traspasos (total)', 'Asesores conectados (suma de días)', 'Asesores que escribieron (suma de días)'],
        ...a.staffing.hours.map((h) => [`${h.h}:00`, h.inbound, h.handoffs, h.online, h.writers]),
        [],
        [`Días con registro de conexión: ${a.staffing.presence_days}. Para el promedio por día, divide entre ese número (conectados) o entre los días con actividad (resto).`],
      ],
      widths: [8, 24, 16, 30, 34],
    },
    {
      name: 'Ventas',
      rows: [
        ['Concepto', 'Detalle', 'Cantidad', 'Monto (USD)'],
        ...a.sales.funnel.map((f) => ['Embudo', f.name, f.n, null]),
        ['Ganadas en el periodo', `${a.sales.won_by_ai} por Nova · ${a.sales.won_by_user} por asesores`, a.sales.won, n(a.sales.won_usd)],
        ['Perdidas', null, a.sales.lost, null],
        ...a.sales.lost_reasons.map((x) => ['Motivo de pérdida', x.k, x.n, null]),
        ['Links de compra', `${a.sales.links_convs} conversaciones`, a.sales.links, n(a.sales.links_usd)],
        ['Pedidos', `${a.sales.orders_auto} detectados automáticamente · ${a.sales.orders_from_links} venían de un link`, a.sales.orders, n(a.sales.orders_usd)],
        ['Pago asistido', null, a.sales.pago_asistido, null],
        ...a.sales.by_brand.map((b) => [`Marca ${brandLabel(b.k)}`, `${b.links} links · ${b.orders} pedidos (USD ${n(b.orders_usd)})`, b.won, n(b.won_usd)]),
        ...a.sales.top_products.map((x) => ['Producto vendido', x.k, x.qty, n(x.usd)]),
      ],
      widths: [22, 60, 10, 12],
    },
    {
      name: 'Postventa',
      rows: [
        ['Embudo', 'Etapa', 'Ahora', 'En el periodo'],
        ...a.service.flatMap((v) => (v.stages ?? []).map((st) => [SERVICE_TITLE[v.vertical] ?? v.vertical, st.name, st.now, st.period])),
        [],
        ['Órdenes consultadas por clientes', `${a.service_orders?.convs ?? 0} conversaciones`, null, a.service_orders?.n ?? 0],
      ],
      widths: [30, 30, 8, 14],
    },
    {
      name: 'Encuestas',
      rows: [
        ['Concepto', 'Valor'],
        ['Enviadas', a.csat.sent],
        ['Respondidas', a.csat.answered],
        ['Promedio', n(a.csat.avg, 1)],
        ['NPS', a.csat.nps],
        ['Promedio atendidas por Nova', n(a.csat.ai, 1)],
        ['Promedio atendidas por asesor', n(a.csat.human, 1)],
        ...a.csat.dist.map((x) => [`Nota ${x.s}`, x.n]),
      ],
      widths: [30, 10],
    },
    {
      name: 'Temas y productos',
      rows: [
        ['Lista', 'Elemento', 'Conversaciones', 'Veces'],
        ...a.topics.offered.map((x) => ['Nova ofrece', x.k, x.convs, x.n]),
        ...a.topics.interest.map((x) => ['Interesan', x.k, x.n, null]),
        ...a.topics.carts.map((x) => ['En carritos', x.k, x.n, x.qty]),
      ],
      widths: [14, 48, 15, 8],
    },
  ];
  downloadBlob(buildXlsx(sheets), `kenex-analitica-${a.from}-a-${a.to}${brand === 'all' ? '' : `-${brand}`}.xlsx`);
}
