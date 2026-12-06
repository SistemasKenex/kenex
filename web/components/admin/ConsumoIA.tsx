'use client';
// Consumo IA (Gabriel, 6-dic-2026): what the agent costs in Anthropic tokens, per day and per month, with the model, the
// tokens and the outcomes. Data: RPC admin_ai_usage (0444), days cut in the country's timezone. The cost is the one the
// agent computes per turn from the price table (supabase/functions/_shared/agent/pricing.ts); the invoice itself lives in
// the Claude Console.
import { useState } from 'react';
import { Icon } from '../Icon';
import { ErrorState, Loading } from '../ui';
import { useSession } from '@/lib/session';
import { useAsync } from '@/lib/hooks';
import { fetchAiUsage } from '@/lib/data/admin';
import { fmt, usd } from '@/lib/format';
import { AI_OUTCOME_LABEL, brandLabel } from '@/lib/labels';
import type { AiUsage } from '@/lib/types';

const PERIODS: { key: string; label: string; days: number | null }[] = [
  { key: '7', label: '7 días', days: 7 },
  { key: '30', label: '30 días', days: 30 },
  { key: '90', label: '90 días', days: 90 },
  { key: 'mes', label: 'Este mes', days: null },
];
const MODEL_LABEL: Record<string, string> = {
  'claude-haiku-5-5': 'Claude Haiku 5.5',
  'claude-sonnet-5-5': 'Claude Sonnet 5.5',
  'claude-opus-5-5': 'Claude Opus 5.5',
};
const OUTCOME_COLOR: Record<string, string> = { answered: 'var(--s1)', handoff: 'var(--s3)', blocked: 'var(--s2)', error: 'var(--s2)', silent: 'var(--line)', shadow: 'var(--s4)' };

// money values need a wider value column than the default 64px
const HBAR = { gridTemplateColumns: '120px 1fr 96px' };
/** Cents matter while the bill is small: 4 decimals under US$ 1, 2 above. */
const money = (n: number | null | undefined) => (n == null ? '—' : usd(n, Math.abs(n) < 1 ? 4 : 2));
const modelLabel = (m: string) => MODEL_LABEL[m] ?? m;
const dayLabel = (d: string) => {
  const [, m, dd] = d.split('-').map(Number);
  return `${dd}/${m}`;
};

export function ConsumoIA() {
  const s = useSession();
  const [period, setPeriod] = useState('30');
  const p = PERIODS.find((x) => x.key === period)!;
  const month = useAsync(() => fetchAiUsage(s.country, s.brand, null), [s.country, s.brand], null);
  const range = useAsync(() => fetchAiUsage(s.country, s.brand, p.days), [s.country, s.brand, p.days], null);
  const reload = () => {
    month.reload();
    range.reload();
  };

  return (
    <section className="card" style={{ marginBottom: 16 }}>
      <div className="card-h">
        <h3 style={{ flex: 1 }}>
          Consumo IA <span className="faint" style={{ fontWeight: 500, fontSize: 12.5 }}>· Anthropic, por {s.brand === 'all' ? 'ambas marcas' : brandLabel(s.brand)}</span>
        </h3>
        <button className="iconbtn" onClick={reload} aria-label="Actualizar consumo">
          <Icon name="refresh" size="sm" />
        </button>
      </div>
      <div style={{ padding: '4px 16px 16px', display: 'grid', gap: 16 }}>
        {month.error ? <ErrorState compact error={`No se pudo calcular el consumo: ${month.error}`} onRetry={month.reload} /> : null}
        {month.loading && !month.data ? <Loading inline /> : null}
        {month.data ? <MonthKpis m={month.data} r={range.data} /> : null}

        <div className="row" style={{ gap: 10, flexWrap: 'wrap' }}>
          <div className="seg" role="group" aria-label="Periodo del consumo">
            {PERIODS.map((x) => (
              <button key={x.key} aria-pressed={period === x.key} onClick={() => setPeriod(x.key)}>
                {x.label}
              </button>
            ))}
          </div>
          {range.data ? (
            <span className="faint" style={{ fontSize: 12 }}>
              Del {dayLabel(range.data.from)} al {dayLabel(range.data.to)} · hora de {range.data.tz.replace('America/', '').replace('_', ' ')}
            </span>
          ) : null}
        </div>
        {range.error ? <ErrorState compact error={`No se pudo calcular el periodo: ${range.error}`} onRetry={range.reload} /> : null}
        {range.loading && !range.data ? <Loading inline /> : null}
        {range.data ? <Period u={range.data} /> : null}
      </div>
    </section>
  );
}

function Kpi({ k, v, d, title }: { k: string; v: React.ReactNode; d?: React.ReactNode; title?: string }) {
  return (
    <div className="kpi" title={title}>
      <div className="k">{k}</div>
      <div className="v">{v}</div>
      {d ? <div className="d">{d}</div> : null}
    </div>
  );
}

function MonthKpis({ m, r }: { m: AiUsage; r: AiUsage | null }) {
  const today = m.days.find((x) => x.d === m.to);
  // yesterday may fall in the previous month: look it up in the period too
  const yKey = m.days.length > 1 ? m.days[m.days.length - 2].d : null;
  const y = (yKey ? m.days.find((x) => x.d === yKey) : undefined) ?? r?.days[r.days.length - 2];
  // Projection at the current pace: spend per day with data × the days left in the month. Under a day of data it
  // would be noise, so it waits.
  const left = Math.max(0, Number(m.month_days) - Number(m.elapsed_days));
  const active = Number(m.active_days);
  const projection = active >= 1 ? Number(m.cost) + (Number(m.cost) / active) * left : null;
  const perDay = active >= 1 ? Number(m.cost) / active : null;
  const perConv = m.convs ? Number(m.cost) / m.convs : null;
  return (
    <div className="kpis" style={{ gridTemplateColumns: 'repeat(auto-fit, minmax(155px, 1fr))' }}>
      <Kpi
        k="Gasto de hoy"
        v={money(today?.cost ?? 0)}
        d={
          <>
            {fmt(today?.turns ?? 0)} turnos · {fmt(today?.convs ?? 0)} conversaciones
            {y ? ` · ayer ${money(y.cost)}` : ''}
          </>
        }
      />
      <Kpi k="Gasto del mes" v={money(m.cost)} d={`Desde el ${dayLabel(m.from)} · ${fmt(m.turns)} turnos`} />
      <Kpi
        k="Proyección al cierre del mes"
        v={projection != null ? money(projection) : '—'}
        d={projection != null ? `Al ritmo de ${money(perDay)} por día` : 'Se calcula cuando haya un día de datos'}
        title="Gasto del mes + gasto promedio por día con datos × días que faltan"
      />
      <Kpi
        k="Costo por conversación"
        v={money(perConv)}
        d={perConv != null ? `${money(perConv * 1000)} por cada 1.000 conversaciones` : 'Sin conversaciones este mes'}
      />
    </div>
  );
}

function Period({ u }: { u: AiUsage }) {
  const [table, setTable] = useState(false);
  const promptTokens = Number(u.tokens_in) + Number(u.cache_read) + Number(u.cache_write);
  const cacheHit = promptTokens ? (Number(u.cache_read) / promptTokens) * 100 : null;
  const maxOutcome = Math.max(1, ...u.outcomes.map((o) => o.n));
  const maxModel = Math.max(1e-9, ...u.models.map((x) => Number(x.cost)));
  const maxBrand = Math.max(1e-9, ...u.brands.map((x) => Number(x.cost)));
  return (
    <div className="grid split-m" style={{ gridTemplateColumns: 'minmax(0,1.6fr) minmax(0,1fr)', gap: 16, alignItems: 'start' }}>
      <div className="card pad chart" style={{ boxShadow: 'none' }}>
        <div className="between" style={{ marginBottom: 6 }}>
          <div>
            <h3>Gasto por día</h3>
            <div className="faint" style={{ fontSize: 12 }}>
              {money(u.cost)} en {fmt(u.turns)} turnos · {fmt(u.convs)} conversaciones
            </div>
          </div>
          <button className="btn xs" onClick={() => setTable((t) => !t)}>
            {table ? 'Ver gráfico' : 'Ver tabla'}
          </button>
        </div>
        {table ? (
          <div className="tbl-wrap" style={{ maxHeight: 320, overflow: 'auto' }}>
            <table className="t">
              <thead>
                <tr>
                  <th>Día</th>
                  <th className="r">Turnos</th>
                  <th className="r">Conversaciones</th>
                  <th className="r">Gasto</th>
                  <th className="r">Por turno</th>
                </tr>
              </thead>
              <tbody>
                {[...u.days].reverse().map((d) => (
                  <tr key={d.d} style={{ cursor: 'default' }}>
                    <td>{dayLabel(d.d)}</td>
                    <td className="r tnum">{fmt(d.turns)}</td>
                    <td className="r tnum">{fmt(d.convs)}</td>
                    <td className="r tnum">{money(Number(d.cost))}</td>
                    <td className="r tnum">{d.turns ? money(Number(d.cost) / d.turns) : '—'}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        ) : (
          <DailyBars days={u.days} />
        )}
      </div>

      <div className="stack">
        <div>
          <h4 style={{ margin: '0 0 6px', fontSize: 13 }}>Modelo</h4>
          {u.models.length ? (
            u.models.map((x) => (
              <div className="hbar" style={HBAR} key={x.model} title={`${modelLabel(x.model)}: ${fmt(x.turns)} turnos · ${money(Number(x.cost))}`}>
                <span className="lb">{modelLabel(x.model)}</span>
                <span className="tr">
                  <i style={{ width: `${(Number(x.cost) / maxModel) * 100}%`, background: 'var(--s1)' }} />
                </span>
                <span className="vl">{money(Number(x.cost))}</span>
              </div>
            ))
          ) : (
            <div className="faint" style={{ fontSize: 12.5 }}>Sin turnos en el periodo.</div>
          )}
        </div>
        <div>
          <h4 style={{ margin: '0 0 6px', fontSize: 13 }}>Tokens</h4>
          <div className="kv" style={{ display: 'grid', gridTemplateColumns: '1fr auto', gap: '4px 12px', fontSize: 12.5 }}>
            <span className="faint">Entrada sin caché</span>
            <span className="tnum">{fmt(Number(u.tokens_in))}</span>
            <span className="faint">Leídos de caché</span>
            <span className="tnum">{fmt(Number(u.cache_read))}</span>
            <span className="faint">Escritos en caché</span>
            <span className="tnum">{fmt(Number(u.cache_write))}</span>
            <span className="faint">Salida (respuestas)</span>
            <span className="tnum">{fmt(Number(u.tokens_out))}</span>
            <span className="faint" title="Tokens de entrada que salieron de la caché (cuestan 10 % del precio normal)">
              Aprovechamiento de caché
            </span>
            <b className="tnum">{cacheHit != null ? `${fmt(cacheHit, 1)} %` : '—'}</b>
            <span className="faint">Latencia promedio / p90</span>
            <span className="tnum">
              {u.latency_avg != null ? `${fmt(Number(u.latency_avg) / 1000, 1)} s` : '—'} / {u.latency_p90 != null ? `${fmt(Number(u.latency_p90) / 1000, 1)} s` : '—'}
            </span>
          </div>
        </div>
        <div>
          <h4 style={{ margin: '0 0 6px', fontSize: 13 }}>Resultado de los turnos</h4>
          {u.outcomes.map((o) => (
            <div className="hbar" style={HBAR} key={o.outcome} title={`${AI_OUTCOME_LABEL[o.outcome] ?? o.outcome}: ${fmt(o.n)} (${fmt((o.n / Math.max(1, u.turns)) * 100, 1)} %)`}>
              <span className="lb">{AI_OUTCOME_LABEL[o.outcome] ?? o.outcome}</span>
              <span className="tr">
                <i style={{ width: `${(o.n / maxOutcome) * 100}%`, background: OUTCOME_COLOR[o.outcome] ?? 'var(--s1)' }} />
              </span>
              <span className="vl">{fmt((o.n / Math.max(1, u.turns)) * 100, 0)} %</span>
            </div>
          ))}
        </div>
        {u.brands.length > 1 ? (
          <div>
            <h4 style={{ margin: '0 0 6px', fontSize: 13 }}>Por marca</h4>
            {u.brands.map((b) => (
              <div className="hbar" style={HBAR} key={b.brand ?? '-'} title={`${brandLabel(b.brand)}: ${fmt(b.turns)} turnos · ${money(Number(b.cost))}`}>
                <span className="lb">{b.brand ? brandLabel(b.brand) : 'Sin marca'}</span>
                <span className="tr">
                  <i style={{ width: `${(Number(b.cost) / maxBrand) * 100}%`, background: 'var(--s2)' }} />
                </span>
                <span className="vl">{money(Number(b.cost))}</span>
              </div>
            ))}
          </div>
        ) : null}
        <div className="faint" style={{ fontSize: 11.5 }}>
          Costo calculado por Kenex en cada turno con la tarifa del modelo. La factura oficial está en la Claude Console (platform.claude.com), en Uso y Costo.
        </div>
      </div>
    </div>
  );
}

function DailyBars({ days }: { days: AiUsage['days'] }) {
  const W = 760,
    H = 220,
    padL = 56,
    padB = 26,
    padT = 10;
  const n = Math.max(1, days.length);
  const max = Math.max(...days.map((d) => Number(d.cost)), 0);
  const top = max > 0 ? niceCeil(max) : 1;
  const cw = (W - padL) / n;
  const bw = Math.max(2, Math.min(34, cw * 0.7));
  const ih = H - padB - padT;
  const every = Math.ceil(n / 12);
  const ticks = [0, top / 2, top];
  return (
    <svg viewBox={`0 0 ${W} ${H}`} role="img" aria-label={`Gasto por día: ${days.filter((d) => d.turns).map((d) => `${dayLabel(d.d)} ${money(Number(d.cost))}`).join(', ') || 'sin gasto'}`}>
      <g className="grid">
        {ticks.map((t) => {
          const y = padT + ih - (t / top) * ih;
          return (
            <g key={t}>
              <line x1={padL} x2={W} y1={y} y2={y} />
              <text x={padL - 6} y={y + 4} textAnchor="end">
                {max > 0 ? `$${fmt(t, t < 1 ? 2 : 0)}` : t === 0 ? '$0' : ''}
              </text>
            </g>
          );
        })}
      </g>
      {days.map((d, i) => {
        const v = Number(d.cost);
        const h = max > 0 ? (v / top) * ih : 0;
        const x = padL + i * cw + (cw - bw) / 2;
        return (
          <g key={d.d}>
            <rect x={x} y={padT + ih - h} width={bw} height={Math.max(h, v > 0 ? 1.5 : 0)} rx={3} fill="var(--s1)" data-tip="">
              <title>{`${dayLabel(d.d)}: ${money(v)} · ${fmt(d.turns)} turnos · ${fmt(d.convs)} conversaciones`}</title>
            </rect>
            {i % every === 0 || i === n - 1 ? (
              <text x={padL + i * cw + cw / 2} y={H - 8} textAnchor="middle">
                {dayLabel(d.d)}
              </text>
            ) : null}
          </g>
        );
      })}
    </svg>
  );
}

/** Round the axis top up to 1, 2 or 5 × 10^k so the ticks read cleanly. */
function niceCeil(v: number): number {
  const p = Math.pow(10, Math.floor(Math.log10(v)));
  const f = v / p;
  return (f <= 1 ? 1 : f <= 2 ? 2 : f <= 5 ? 5 : 10) * p;
}
