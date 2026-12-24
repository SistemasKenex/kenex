'use client';
// Encuestas de satisfacción (Gabriel, 6-dic-2026): what customers answered when their conversation closed (0448),
// the NPS and its breakdowns, every comment with a link to its conversation, and an AI analysis of the comments.
// Data: RPCs csat_stats / csat_responses (RLS: admin and supervisor of the country, brand scope) and the Edge Function
// csat-insights (cached in csat_insights).
import Link from 'next/link';
import { useMemo, useState } from 'react';
import { Icon } from '../Icon';
import { Empty, ErrorState, Loading, useToast } from '../ui';
import { useSession } from '@/lib/session';
import { useAsync } from '@/lib/hooks';
import { fetchCsatResponses, fetchCsatStats, fetchLastInsight, runInsights, type CsatGroup, type CsatInsight, type CsatResponse, type CsatStats } from '@/lib/data/csat';
import { errMsg, fmt } from '@/lib/format';
import { brandLabel, CHANNEL_LABEL } from '@/lib/labels';
import type { ChannelKind } from '@/lib/types';

const PERIODS: { key: string; label: string; days: number | null }[] = [
  { key: '7', label: '7 días', days: 7 },
  { key: '30', label: '30 días', days: 30 },
  { key: '90', label: '90 días', days: 90 },
  { key: 'mes', label: 'Este mes', days: null },
];
const CLOSE_LABEL: Record<string, string> = { won: 'Venta ganada', lost: 'Venta perdida', closed: 'Caso cerrado', resolved: 'Resuelta' };
const TIPO_PILL: Record<string, string> = { elogio: 'ok', queja: 'bad', sugerencia: 'warn', mixto: 'line' };
const SKIP_LABEL: Record<string, string> = {
  enviada_hace_poco: 'ya recibió una en los últimos 7 días',
  fuera_ventana_24h: 'fuera de la ventana de 24 h de WhatsApp o Instagram',
  desactivada: 'encuesta desactivada',
  ya_respondio: 'ya había respondido una encuesta',
  sin_atencion_humana: 'solo la atendió Nova',
  mensajes_recuperados: 'conversación con mensajes recuperados',
};
type Group = 'all' | 'pro' | 'pas' | 'det' | 'com';
const groupOf = (score: number): Exclude<Group, 'all' | 'com'> => (score >= 9 ? 'pro' : score >= 7 ? 'pas' : 'det');
const scoreColor = (score: number) => (score >= 9 ? 'var(--ok)' : score >= 7 ? 'var(--warn)' : 'var(--bad)');
const dayLabel = (d: string) => {
  const [, m, dd] = d.slice(0, 10).split('-').map(Number);
  return `${dd}/${m}`;
};
const npsText = (n: number | null | undefined) => (n == null ? '—' : `${n > 0 ? '+' : ''}${fmt(n)}`);

export function EncuestasView() {
  const s = useSession();
  const [period, setPeriod] = useState('30');
  const p = PERIODS.find((x) => x.key === period)!;
  const stats = useAsync(() => fetchCsatStats(s.country, s.brand, p.days), [s.country, s.brand, p.days], null);
  const answers = useAsync(() => fetchCsatResponses(s.country, s.brand, p.days), [s.country, s.brand, p.days], []);
  const reload = () => {
    stats.reload();
    answers.reload();
  };

  return (
    <div className="page">
      <div className="ph-title">
        <div>
          <h2>Encuestas de satisfacción</h2>
          <p>
            Cuando una conversación se cierra (ganada, perdida, respondida, resuelta o cerrada) y pasan 8 horas sin que el cliente vuelva a escribir, recibe la pregunta «¿Qué tan probable es que nos recomiendes?», de 0 a 10, con un comentario opcional. Si el cliente ya respondió una encuesta, no se le vuelve a enviar.
          </p>
        </div>
        <button className="iconbtn" onClick={reload} aria-label="Actualizar encuestas">
          <Icon name="refresh" size="sm" />
        </button>
      </div>
      <div className="row" style={{ gap: 10, flexWrap: 'wrap', marginBottom: 14 }}>
        <div className="seg" role="group" aria-label="Periodo">
          {PERIODS.map((x) => (
            <button key={x.key} aria-pressed={period === x.key} onClick={() => setPeriod(x.key)}>
              {x.label}
            </button>
          ))}
        </div>
        {stats.data ? (
          <span className="faint" style={{ fontSize: 12 }}>
            Del {dayLabel(stats.data.from)} al {dayLabel(stats.data.to)} · {s.brand === 'all' ? 'ambas marcas' : brandLabel(s.brand)}
          </span>
        ) : null}
      </div>
      {stats.error ? <ErrorState error={`No se pudieron cargar las encuestas: ${stats.error}`} onRetry={stats.reload} /> : null}
      {stats.loading && !stats.data ? <Loading /> : null}
      {stats.data ? <Summary st={stats.data} /> : null}
      {stats.data && stats.data.answered > 0 ? <Breakdowns st={stats.data} /> : null}
      <Insights days={p.days} comments={stats.data?.comments ?? 0} />
      <Answers rows={answers.data ?? []} loading={answers.loading} error={answers.error} onRetry={answers.reload} />
    </div>
  );
}

function Kpi({ k, v, d, title, color }: { k: string; v: React.ReactNode; d?: React.ReactNode; title?: string; color?: string }) {
  return (
    <div className="kpi" title={title}>
      <div className="k">{k}</div>
      <div className="v" style={color ? { color } : undefined}>
        {v}
      </div>
      {d ? <div className="d">{d}</div> : null}
    </div>
  );
}

function Summary({ st }: { st: CsatStats }) {
  const a = st.answered;
  const pct = (n: number) => (a ? (n / a) * 100 : 0);
  const skipped = Object.entries(st.skip_reasons ?? {});
  return (
    <section className="card" style={{ marginBottom: 16 }}>
      <div style={{ padding: 16, display: 'grid', gap: 14 }}>
        <div className="kpis" style={{ gridTemplateColumns: 'repeat(auto-fit, minmax(160px, 1fr))' }}>
          <Kpi
            k="NPS"
            v={npsText(st.nps)}
            color={st.nps == null ? undefined : st.nps >= 50 ? 'var(--ok)' : st.nps >= 0 ? 'var(--warn)' : 'var(--bad)'}
            d={a ? `% promotores − % detractores · ${fmt(a)} respuestas` : 'Aún no hay respuestas'}
            title="Net Promoter Score: de −100 a +100. Promotores 9-10, pasivos 7-8, detractores 0-6."
          />
          <Kpi k="Respuestas" v={fmt(a)} d={st.sent ? `De ${fmt(st.sent)} encuestas enviadas · ${st.response_rate != null ? `${fmt(st.response_rate, 1)} %` : '—'} responde` : 'Sin encuestas enviadas'} />
          <Kpi k="Promedio" v={st.avg_score != null ? `${fmt(Number(st.avg_score), 1)} / 10` : '—'} d={`${fmt(st.comments)} con comentario`} />
          <Kpi
            k="No enviadas"
            v={fmt(st.skipped)}
            d={skipped.length ? skipped.map(([k, n]) => `${fmt(n)} ${SKIP_LABEL[k] ?? k}`).join(' · ') : 'Todas las que tocaban salieron'}
          />
        </div>
        {a ? (
          <div>
            <div className="between" style={{ fontSize: 12.5, marginBottom: 6 }}>
              <span>
                <b style={{ color: 'var(--ok)' }}>{fmt(pct(st.promoters), 0)} % promotores</b> ({fmt(st.promoters)})
              </span>
              <span>
                <b style={{ color: 'var(--warn)' }}>{fmt(pct(st.passives), 0)} % pasivos</b> ({fmt(st.passives)})
              </span>
              <span>
                <b style={{ color: 'var(--bad)' }}>{fmt(pct(st.detractors), 0)} % detractores</b> ({fmt(st.detractors)})
              </span>
            </div>
            <div style={{ display: 'flex', height: 10, borderRadius: 99, overflow: 'hidden', background: 'var(--line)' }} role="img" aria-label={`${fmt(pct(st.promoters), 0)} % promotores, ${fmt(pct(st.passives), 0)} % pasivos, ${fmt(pct(st.detractors), 0)} % detractores`}>
              <i style={{ width: `${pct(st.promoters)}%`, background: 'var(--ok)' }} />
              <i style={{ width: `${pct(st.passives)}%`, background: 'var(--warn)' }} />
              <i style={{ width: `${pct(st.detractors)}%`, background: 'var(--bad)' }} />
            </div>
          </div>
        ) : null}
      </div>
    </section>
  );
}

function Breakdowns({ st }: { st: CsatStats }) {
  const maxScore = Math.max(1, ...st.scores.map((x) => x.n));
  return (
    <div className="grid split-m" style={{ gridTemplateColumns: 'minmax(0,1.4fr) minmax(0,1fr)', gap: 16, alignItems: 'start', marginBottom: 16 }}>
      <section className="card pad chart">
        <h3 style={{ marginBottom: 2 }}>Respuestas por día</h3>
        <div className="faint" style={{ fontSize: 12, marginBottom: 6 }}>
          Altura = respuestas · color = NPS del día
        </div>
        <DailyBars days={st.days} />
        <h4 style={{ margin: '14px 0 6px', fontSize: 13 }}>Distribución de puntajes</h4>
        <div style={{ display: 'grid', gridTemplateColumns: 'repeat(11, 1fr)', gap: 4, alignItems: 'end', height: 90 }}>
          {st.scores.map((x) => (
            <div key={x.score} style={{ display: 'grid', gap: 3, justifyItems: 'center' }} title={`${x.score}: ${fmt(x.n)} respuestas`}>
              <span className="faint" style={{ fontSize: 10.5 }}>{x.n ? fmt(x.n) : ''}</span>
              <i style={{ display: 'block', width: '100%', height: Math.max(x.n ? 4 : 1, (x.n / maxScore) * 56), background: x.n ? scoreColor(x.score) : 'var(--line)', borderRadius: 3 }} />
              <span style={{ fontSize: 11 }}>{x.score}</span>
            </div>
          ))}
        </div>
      </section>
      <section className="card pad stack">
        <GroupBars title="Por asesor" rows={st.by_assignee.map((g) => ({ ...g, label: g.name ?? 'Sin asesor' }))} />
        <GroupBars title="Por tipo de cierre" rows={st.by_close.map((g) => ({ ...g, label: CLOSE_LABEL[g.key ?? ''] ?? g.key ?? '—' }))} />
        <GroupBars title="Por canal" rows={st.by_channel.map((g) => ({ ...g, label: CHANNEL_LABEL[(g.key ?? 'webchat') as ChannelKind] ?? g.key ?? '—' }))} />
        {st.by_brand.length > 1 ? <GroupBars title="Por marca" rows={st.by_brand.map((g) => ({ ...g, label: g.key ? brandLabel(g.key) : 'Sin marca' }))} /> : null}
      </section>
    </div>
  );
}

/** NPS per group on a −100..+100 axis (centered), with answers and average in the tooltip. */
function GroupBars({ title, rows }: { title: string; rows: (CsatGroup & { label: string })[] }) {
  if (!rows.length) return null;
  return (
    <div>
      <h4 style={{ margin: '0 0 6px', fontSize: 13 }}>{title}</h4>
      {rows.map((g, i) => {
        const nps = g.nps ?? 0;
        return (
          <div key={`${g.label}-${i}`} className="hbar" style={{ gridTemplateColumns: '130px 1fr 92px' }} title={`${g.label}: NPS ${npsText(g.nps)} · ${fmt(g.n)} respuestas · promedio ${g.avg != null ? fmt(Number(g.avg), 1) : '—'}`}>
            <span className="lb">{g.label}</span>
            <span className="tr" style={{ position: 'relative' }}>
              <i style={{ position: 'absolute', left: nps >= 0 ? '50%' : `${50 + nps / 2}%`, width: `${Math.abs(nps) / 2}%`, top: 0, bottom: 0, background: nps >= 50 ? 'var(--ok)' : nps >= 0 ? 'var(--warn)' : 'var(--bad)' }} />
              <i style={{ position: 'absolute', left: '50%', top: -2, bottom: -2, width: 1, background: 'var(--muted, #a1a1aa)' }} />
            </span>
            <span className="vl">
              {npsText(g.nps)} <span className="faint">({fmt(g.n)})</span>
            </span>
          </div>
        );
      })}
    </div>
  );
}

function DailyBars({ days }: { days: CsatStats['days'] }) {
  const W = 760,
    H = 180,
    padL = 34,
    padB = 24,
    padT = 8;
  const n = Math.max(1, days.length);
  const max = Math.max(1, ...days.map((d) => d.n));
  const cw = (W - padL) / n;
  const bw = Math.max(2, Math.min(30, cw * 0.7));
  const ih = H - padB - padT;
  const every = Math.ceil(n / 12);
  return (
    <svg viewBox={`0 0 ${W} ${H}`} role="img" aria-label={`Respuestas por día: ${days.filter((d) => d.n).map((d) => `${dayLabel(d.d)} ${d.n} (NPS ${npsText(d.nps)})`).join(', ') || 'sin respuestas'}`}>
      <g className="grid">
        {[0, max].map((t) => {
          const y = padT + ih - (t / max) * ih;
          return (
            <g key={t}>
              <line x1={padL} x2={W} y1={y} y2={y} />
              <text x={padL - 6} y={y + 4} textAnchor="end">
                {fmt(t)}
              </text>
            </g>
          );
        })}
      </g>
      {days.map((d, i) => {
        const h = (d.n / max) * ih;
        const x = padL + i * cw + (cw - bw) / 2;
        const c = d.nps == null ? 'var(--line)' : d.nps >= 50 ? 'var(--ok)' : d.nps >= 0 ? 'var(--warn)' : 'var(--bad)';
        return (
          <g key={d.d}>
            <rect x={x} y={padT + ih - h} width={bw} height={Math.max(h, d.n ? 1.5 : 0)} rx={3} fill={c}>
              <title>{`${dayLabel(d.d)}: ${fmt(d.n)} respuestas · NPS ${npsText(d.nps)} · promedio ${d.avg != null ? fmt(Number(d.avg), 1) : '—'}`}</title>
            </rect>
            {i % every === 0 || i === n - 1 ? (
              <text x={padL + i * cw + cw / 2} y={H - 7} textAnchor="middle">
                {dayLabel(d.d)}
              </text>
            ) : null}
          </g>
        );
      })}
    </svg>
  );
}

function Insights({ days, comments }: { days: number | null; comments: number }) {
  const s = useSession();
  const toast = useToast();
  const last = useAsync(() => fetchLastInsight(s.country, s.brand, days), [s.country, s.brand, days], null);
  const [busy, setBusy] = useState(false);
  const [fresh, setFresh] = useState<CsatInsight | null>(null);
  const shown = fresh ?? last.data;
  const run = async () => {
    setBusy(true);
    try {
      setFresh(await runInsights(s.country, s.brand, days));
    } catch (e) {
      toast(errMsg(e), 'err');
    } finally {
      setBusy(false);
    }
  };
  return (
    <section className="card" style={{ marginBottom: 16 }}>
      <div className="card-h">
        <h3 style={{ flex: 1 }}>
          <Icon name="spark" size="sm" /> Análisis de los comentarios con IA
        </h3>
        {shown ? (
          <span className="faint" style={{ fontSize: 12 }}>
            {fmt(shown.n_comments)} comentarios · {new Date(shown.created_at).toLocaleString('es-VE', { dateStyle: 'short', timeStyle: 'short' })}
          </span>
        ) : null}
        <button className="btn sm" onClick={run} disabled={busy || comments < 3} title={comments < 3 ? 'Hacen falta al menos 3 comentarios en el periodo' : 'Lee todos los comentarios del periodo y resume temas, elogios y mejoras'}>
          <Icon name="refresh" size="xs" />
          {busy ? 'Analizando…' : shown ? 'Actualizar análisis' : 'Analizar comentarios'}
        </button>
      </div>
      <div style={{ padding: '4px 16px 16px' }}>
        {last.error ? <ErrorState compact error={`No se pudo cargar el último análisis: ${last.error}`} onRetry={last.reload} /> : null}
        {!shown ? (
          <p className="faint" style={{ fontSize: 13, margin: 0 }}>
            {comments < 3 ? `Cuando haya al menos 3 comentarios en el periodo (hay ${fmt(comments)}) podrás analizarlos: temas que se repiten, qué elogian y qué hay que mejorar.` : 'Pulsa «Analizar comentarios» para leer todos los comentarios del periodo y resumir temas, elogios y mejoras.'}
          </p>
        ) : (
          <div style={{ display: 'grid', gap: 14 }}>
            <p style={{ margin: 0, fontSize: 13.5, lineHeight: 1.5 }}>{shown.result.resumen}</p>
            {shown.result.alertas?.length ? (
              <div className="card pad" style={{ boxShadow: 'none', borderColor: 'var(--bad)' }}>
                <b style={{ color: 'var(--bad)', fontSize: 13 }}>
                  <Icon name="alert" size="xs" /> Para atender ya
                </b>
                <ul style={{ margin: '6px 0 0', paddingLeft: 18, fontSize: 13 }}>
                  {shown.result.alertas.map((x, i) => (
                    <li key={i}>{x}</li>
                  ))}
                </ul>
              </div>
            ) : null}
            <div className="grid split-m" style={{ gridTemplateColumns: '1fr 1fr', gap: 14 }}>
              <div>
                <h4 style={{ margin: '0 0 6px', fontSize: 13, color: 'var(--ok)' }}>Lo que valoran</h4>
                <ul style={{ margin: 0, paddingLeft: 18, fontSize: 13 }}>
                  {shown.result.elogios.map((x, i) => (
                    <li key={i}>{x}</li>
                  ))}
                </ul>
              </div>
              <div>
                <h4 style={{ margin: '0 0 6px', fontSize: 13, color: 'var(--bad)' }}>Qué mejorar</h4>
                <ul style={{ margin: 0, paddingLeft: 18, fontSize: 13 }}>
                  {shown.result.mejoras.map((x, i) => (
                    <li key={i}>{x}</li>
                  ))}
                </ul>
              </div>
            </div>
            {shown.result.temas.length ? (
              <div className="tbl-wrap">
                <table className="t mcards">
                  <thead>
                    <tr>
                      <th>Tema</th>
                      <th>Tipo</th>
                      <th className="r">Menciones</th>
                      <th>Ejemplo</th>
                    </tr>
                  </thead>
                  <tbody>
                    {shown.result.temas.map((t, i) => (
                      <tr key={i} style={{ cursor: 'default' }}>
                        <td>
                          <b style={{ fontSize: 13 }}>{t.tema}</b>
                        </td>
                        <td data-label="Tipo">
                          <span className={`pill ${TIPO_PILL[t.tipo] ?? 'line'}`}>{t.tipo}</span>
                        </td>
                        <td data-label="Menciones" className="r tnum">
                          {fmt(t.menciones)}
                        </td>
                        <td data-label="Ejemplo" style={{ fontSize: 12.5 }} className="faint">
                          «{t.ejemplo}»
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            ) : null}
            <div className="faint" style={{ fontSize: 11.5 }}>
              Generado con Claude a partir del texto de los comentarios (sin nombres ni datos de contacto). Revisa las citas antes de tomar decisiones.
            </div>
          </div>
        )}
      </div>
    </section>
  );
}

function Answers({ rows, loading, error, onRetry }: { rows: CsatResponse[]; loading: boolean; error: string | null; onRetry: () => void }) {
  const [group, setGroup] = useState<Group>('all');
  const [q, setQ] = useState('');
  const list = useMemo(() => {
    const t = q.trim().toLowerCase();
    return rows.filter(
      (r) =>
        (group === 'all' || (group === 'com' ? !!r.comment : groupOf(r.score) === group)) &&
        (!t || `${r.comment ?? ''} ${r.contact_name ?? ''} ${r.assignee_name ?? ''} ${r.conversation_number ?? ''}`.toLowerCase().includes(t)),
    );
  }, [rows, group, q]);
  const count = (g: Group) => (g === 'all' ? rows.length : g === 'com' ? rows.filter((r) => r.comment).length : rows.filter((r) => groupOf(r.score) === g).length);
  const TABS: { key: Group; label: string }[] = [
    { key: 'all', label: 'Todas' },
    { key: 'det', label: 'Detractores' },
    { key: 'pas', label: 'Pasivos' },
    { key: 'pro', label: 'Promotores' },
    { key: 'com', label: 'Con comentario' },
  ];
  return (
    <section className="card">
      <div className="card-h" style={{ flexWrap: 'wrap', gap: 8 }}>
        <h3 style={{ marginRight: 8 }}>Respuestas</h3>
        <div className="seg" role="group" aria-label="Filtrar respuestas">
          {TABS.map((t) => (
            <button key={t.key} aria-pressed={group === t.key} onClick={() => setGroup(t.key)}>
              {t.label} ({fmt(count(t.key))})
            </button>
          ))}
        </div>
        <input className="inp" style={{ maxWidth: 240, marginLeft: 'auto' }} placeholder="Buscar en comentarios…" value={q} onChange={(e) => setQ(e.target.value)} aria-label="Buscar en las respuestas" />
      </div>
      {error ? <ErrorState error={`No se pudieron cargar las respuestas: ${error}`} onRetry={onRetry} /> : null}
      {loading && !rows.length ? <Loading /> : null}
      {!loading && !error && !list.length ? <Empty icon="star" title={rows.length ? 'Ninguna respuesta coincide' : 'Aún no hay respuestas en este periodo'} /> : null}
      {list.length ? (
        <div className="tbl-wrap">
          <table className="t mcards">
            <thead>
              <tr>
                <th style={{ width: 70 }}>Puntaje</th>
                <th>Comentario</th>
                <th>Cliente</th>
                <th>Atendió</th>
                <th>Cierre</th>
                <th>Fecha</th>
                <th aria-label="Conversación" />
              </tr>
            </thead>
            <tbody>
              {list.map((r) => (
                <tr key={r.id} style={{ cursor: 'default' }}>
                  <td data-label="Puntaje">
                    <b className="tnum" style={{ fontSize: 15, color: scoreColor(r.score) }}>{r.score}</b>
                    <span className="faint">/10</span>
                  </td>
                  <td data-label="Comentario" style={{ fontSize: 13, maxWidth: 420 }}>
                    {r.comment ? `«${r.comment}»` : <span className="faint">Sin comentario</span>}
                  </td>
                  <td data-label="Cliente" style={{ fontSize: 12.5 }}>
                    {r.contact_name ?? '—'}
                    <div className="faint" style={{ fontSize: 11.5 }}>
                      {CHANNEL_LABEL[r.channel_kind as ChannelKind] ?? r.channel_kind}
                      {r.brand ? ` · ${brandLabel(r.brand)}` : ''}
                    </div>
                  </td>
                  <td data-label="Atendió" style={{ fontSize: 12.5 }}>{r.assignee_name ?? (r.handled_by === 'ai' ? 'Nova (IA)' : '—')}</td>
                  <td data-label="Cierre" style={{ fontSize: 12.5 }}>{r.stage_name ?? CLOSE_LABEL[r.close_kind] ?? r.close_kind}</td>
                  <td data-label="Fecha" style={{ fontSize: 12.5 }} className="tnum">
                    {new Date(r.answered_at).toLocaleString('es-VE', { dateStyle: 'short', timeStyle: 'short' })}
                  </td>
                  <td data-m="acts" style={{ textAlign: 'right' }}>
                    <Link className="btn xs" href={`/inbox?c=${r.conversation_id}`} title="Abrir la conversación">
                      #{r.conversation_number ?? '—'}
                    </Link>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      ) : null}
    </section>
  );
}
