'use client';
import Link from 'next/link';
import { useEffect, useState } from 'react';
import { Icon } from '../Icon';
import { ConsumoIA } from './ConsumoIA';
import { BrandTag, Chan, Empty, ErrorState, LoadMore, Loading, SkeletonRows, Toggle, Vert, useToast } from '../ui';
import { useSession } from '@/lib/session';
import { useAsync, useKeyset } from '@/lib/hooks';
import { fetchAiRuns, fetchInboxes, fetchSettings, fetchToolCalls, setCountryAi, setInboxAiMode, upsertSetting, type RunCursor } from '@/lib/data/admin';
import { supabase } from '@/lib/supabase/client';
import { dateTime, errMsg, fmt, usd } from '@/lib/format';
import { AI_MODE_LABEL, AI_OUTCOME_LABEL, AI_OUTCOME_PILL, intentLabel } from '@/lib/labels';
import type { AiMode, AiOutcome, AiRun, ChannelKind, Inbox, Vertical } from '@/lib/types';

const MODES: AiMode[] = ['off', 'shadow', 'auto'];
const MODE_HELP: Record<AiMode, string> = {
  off: 'La IA no responde; todo va a la cola humana.',
  shadow: 'La IA redacta y registra, pero no envía. Sirve para medir antes de encender.',
  auto: 'La IA responde sola y pasa a humano según las reglas.',
};

export function AgenteView() {
  const s = useSession();
  const toast = useToast();
  const isAdmin = s.can('agente', 'edit');
  const inboxes = useAsync(() => fetchInboxes(s.country), [s.country], []);
  const channels = useAsync(async () => {
    const { data, error } = await supabase().from('channel_accounts').select('id, kind, status').eq('country', s.country);
    if (error) throw error;
    return new Map((data ?? []).map((c) => [c.id, c as { id: string; kind: ChannelKind; status: string }]));
  }, [s.country]);
  const settings = useAsync(() => fetchSettings(['ai_global_enabled']), [], []);
  const globalOn = (settings.data ?? []).find((x) => x.key === 'ai_global_enabled')?.value !== false;
  const country = s.countries.find((c) => c.code === s.country);
  const [countryOn, setCountryOn] = useState<boolean | null>(null);
  useEffect(() => {
    // eslint-disable-next-line react-hooks/set-state-in-effect -- mirror the session value until the user flips it
    setCountryOn(country ? country.ai_enabled : null);
  }, [country]);

  const changeMode = async (ib: Inbox, mode: AiMode) => {
    inboxes.setData((xs) => (xs ?? []).map((x) => (x.id === ib.id ? { ...x, ai_mode: mode } : x)));
    try {
      await setInboxAiMode(ib.id, mode);
      toast(`${ib.name}: ${AI_MODE_LABEL[mode]}`);
    } catch (e) {
      inboxes.reload();
      toast(`No se pudo cambiar: ${errMsg(e)}`, 'err');
    }
  };
  const flipGlobal = async (v: boolean) => {
    if (!v || window.confirm('¿Encender la IA en toda la plataforma?')) {
      try {
        await upsertSetting('ai_global_enabled', v);
        settings.reload();
        toast(v ? 'IA encendida en la plataforma' : 'IA apagada en toda la plataforma: todo va a humanos');
      } catch (e) {
        toast(`No se pudo cambiar: ${errMsg(e)}`, 'err');
      }
    }
  };
  const flipCountry = async (v: boolean) => {
    setCountryOn(v);
    try {
      await setCountryAi(s.country, v);
      toast(v ? `IA encendida en ${s.country}` : `IA apagada en ${s.country}`);
    } catch (e) {
      setCountryOn(!v);
      toast(`No se pudo cambiar: ${errMsg(e)}`, 'err');
    }
  };

  return (
    <div className="page">
      <div className="ph-title">
        <div>
          <h2>Agente IA</h2>
          <p>Consumo y gasto en IA, modo por bandeja, interruptores de emergencia y cada turno del agente con sus herramientas, costo y latencia.</p>
        </div>
      </div>
      <ConsumoIA />
      <div className="grid split-t" style={{ gridTemplateColumns: 'minmax(520px, 0.9fr) minmax(0, 1fr)', gap: 16, alignItems: 'start' }}>
        <div style={{ display: 'grid', gap: 16 }}>
          <section className="card">
            <div className="card-h">
              <h3>Interruptores</h3>
            </div>
            <div style={{ padding: '4px 16px 14px', display: 'grid', gap: 12 }}>
              <div className="between">
                <div>
                  <b style={{ fontSize: 13.5 }}>IA en toda la plataforma</b>
                  <div className="faint" style={{ fontSize: 12 }}>
                    Apagarla manda todo a humanos de inmediato. {isAdmin ? '' : 'Solo admin.'}
                  </div>
                </div>
                {settings.loading ? <span className="spinner" /> : <Toggle checked={globalOn} onChange={flipGlobal} label="IA global" disabled={!isAdmin} />}
              </div>
              <div className="between">
                <div>
                  <b style={{ fontSize: 13.5 }}>IA en {country?.name ?? s.country}</b>
                  <div className="faint" style={{ fontSize: 12 }}>Afecta todas las bandejas del país.</div>
                </div>
                <Toggle checked={Boolean(countryOn)} onChange={flipCountry} label={`IA en ${s.country}`} disabled={!isAdmin || countryOn === null} />
              </div>
              {settings.error ? <ErrorState compact error={settings.error} onRetry={settings.reload} /> : null}
            </div>
          </section>
          <section className="card">
            <div className="card-h">
              <h3>Modo por bandeja</h3>
            </div>
            {inboxes.loading ? <Loading inline /> : null}
            {inboxes.error ? <ErrorState compact error={`No se pudieron cargar las bandejas: ${inboxes.error}`} onRetry={inboxes.reload} /> : null}
            {!inboxes.loading && !inboxes.error && !(inboxes.data ?? []).length ? <Empty icon="inbox" title="Sin bandejas en este país" /> : null}
            <div style={{ padding: '0 16px 12px' }}>
              {(inboxes.data ?? []).map((ib) => {
                const ch = ib.channel_account_id ? channels.data?.get(ib.channel_account_id) : undefined;
                return (
                  <div key={ib.id} style={{ padding: '10px 0', borderTop: '1px solid var(--line-2)' }}>
                    <div className="between" style={{ gap: 8 }}>
                      <div className="row" style={{ gap: 6, minWidth: 0 }}>
                        {ch ? <Chan kind={ch.kind} /> : null}
                        <b style={{ fontSize: 13, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{ib.name}</b>
                        {ch && ch.status !== 'active' ? <span className="pill warn">{ch.status === 'pending_setup' ? 'Por conectar' : ch.status}</span> : null}
                      </div>
                      <div className="seg" role="group" aria-label={`Modo IA de ${ib.name}`}>
                        {MODES.map((m) => (
                          <button key={m} aria-pressed={ib.ai_mode === m} disabled={!isAdmin} onClick={() => ib.ai_mode !== m && changeMode(ib, m)} title={MODE_HELP[m]}>
                            {AI_MODE_LABEL[m]}
                          </button>
                        ))}
                      </div>
                    </div>
                    <div className="faint" style={{ fontSize: 11.5, marginTop: 4 }}>
                      {MODE_HELP[ib.ai_mode]} {ib.debounce_ms ? `Agrupa mensajes ${fmt(ib.debounce_ms / 1000, 1)} s.` : ''}
                    </div>
                  </div>
                );
              })}
            </div>
          </section>
        </div>
        <Runs />
      </div>
    </div>
  );
}

function Runs() {
  const s = useSession();
  const [outcome, setOutcome] = useState<AiOutcome | ''>('');
  const runs = useKeyset<AiRun, RunCursor>((cur) => fetchAiRuns(s.country, s.brand, outcome || null, cur), [s.country, s.brand, outcome]);
  const [open, setOpen] = useState<AiRun | null>(null);
  return (
    <section className="card">
      <div className="card-h">
        <h3 style={{ flex: 1 }}>Turnos recientes · 30 días</h3>
        <select className="sel" style={{ width: 170, height: 32, fontSize: 12.5 }} value={outcome} onChange={(e) => setOutcome(e.target.value as AiOutcome | '')} aria-label="Resultado">
          <option value="">Todos los resultados</option>
          {(Object.keys(AI_OUTCOME_LABEL) as AiOutcome[]).map((o) => (
            <option key={o} value={o}>
              {AI_OUTCOME_LABEL[o]}
            </option>
          ))}
        </select>
        <button className="iconbtn" onClick={runs.reload} aria-label="Actualizar">
          <Icon name="refresh" size="sm" />
        </button>
      </div>
      {runs.error ? <ErrorState error={`No se pudieron cargar los turnos: ${runs.error}`} onRetry={runs.reload} /> : null}
      {runs.loading ? <SkeletonRows n={5} h={44} /> : null}
      {!runs.loading && !runs.error && !runs.items.length ? (
        <Empty icon="spark" title="Sin turnos del agente todavía">
          Cuando el agente responda (o redacte en modo sombra) cada turno aparecerá aquí con sus herramientas.
        </Empty>
      ) : null}
      {runs.items.length ? (
        <div className="tbl-wrap">
          <table className="t">
            <thead>
              <tr>
                <th>Hora</th>
                <th>Resultado</th>
                <th>Vertical</th>
                <th>Intención</th>
                <th style={{ textAlign: 'right' }}>Tokens</th>
                <th style={{ textAlign: 'right' }}>Costo</th>
                <th style={{ textAlign: 'right' }}>Latencia</th>
              </tr>
            </thead>
            <tbody>
              {runs.items.map((r) => (
                <tr key={r.id} onClick={() => setOpen(r)} style={{ cursor: 'pointer' }}>
                  <td style={{ whiteSpace: 'nowrap', fontSize: 12.5 }}>{dateTime(r.created_at)}</td>
                  <td>
                    <span className={`pill ${AI_OUTCOME_PILL[r.outcome] ?? ''}`}>{AI_OUTCOME_LABEL[r.outcome] ?? r.outcome}</span>
                    {r.error ? <Icon name="alert" size="xs" className="bad" title={r.error} /> : null}
                  </td>
                  <td>{r.vertical ? <Vert v={r.vertical as Vertical} /> : <span className="faint">—</span>}</td>
                  <td style={{ fontSize: 12.5 }}>{r.intent ? intentLabel(r.intent) : '—'}</td>
                  <td style={{ textAlign: 'right', fontSize: 12.5 }}>{fmt((r.tokens_in ?? 0) + (r.tokens_out ?? 0))}</td>
                  <td style={{ textAlign: 'right', fontSize: 12.5 }}>{r.cost_usd != null ? usd(r.cost_usd, 4) : '—'}</td>
                  <td style={{ textAlign: 'right', fontSize: 12.5 }}>{r.latency_ms != null ? `${fmt(r.latency_ms / 1000, 1)} s` : '—'}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      ) : null}
      <LoadMore hasMore={runs.hasMore} loading={runs.loadingMore} onMore={runs.loadMore} />
      {open ? <RunDrawer run={open} onClose={() => setOpen(null)} /> : null}
    </section>
  );
}

function RunDrawer({ run, onClose }: { run: AiRun; onClose: () => void }) {
  const tools = useAsync(() => fetchToolCalls(run), [run.id], []);
  useEffect(() => {
    const k = (e: KeyboardEvent) => e.key === 'Escape' && onClose();
    window.addEventListener('keydown', k);
    return () => window.removeEventListener('keydown', k);
  }, [onClose]);
  const kv: [string, React.ReactNode][] = [
    ['Modelo', run.model ?? '—'],
    ['Perfil', run.profile_version != null ? `v${run.profile_version}` : '—'],
    ['Marca', <BrandTag key="b" brand={run.brand} />],
    ['Etapa', run.stage_key ?? '—'],
    ['Tokens entrada / salida', `${fmt(run.tokens_in ?? 0)} / ${fmt(run.tokens_out ?? 0)}`],
    ['Caché lectura / escritura', `${fmt(run.tokens_cache_read ?? 0)} / ${fmt(run.tokens_cache_write ?? 0)}`],
    ['Costo', run.cost_usd != null ? usd(run.cost_usd, 4) : '—'],
    ['Latencia', run.latency_ms != null ? `${fmt(run.latency_ms)} ms` : '—'],
    ['Alertas de guardas', run.guard_flags?.length ? run.guard_flags.join(', ') : 'Ninguna'],
  ];
  return (
    <div className="scrim" onMouseDown={(e) => e.target === e.currentTarget && onClose()}>
      <aside className="drawer" role="dialog" aria-modal="true" aria-label="Detalle del turno">
        <div className="dh">
          <Icon name="spark" />
          <h3>
            Turno · {dateTime(run.created_at)} <span className={`pill ${AI_OUTCOME_PILL[run.outcome] ?? ''}`}>{AI_OUTCOME_LABEL[run.outcome] ?? run.outcome}</span>
          </h3>
          {run.conversation_id ? (
            <Link className="btn xs" href={`/inbox?c=${run.conversation_id}`}>
              <Icon name="msg" size="xs" />
              Ver conversación
            </Link>
          ) : null}
          <button className="iconbtn" onClick={onClose} aria-label="Cerrar">
            <Icon name="x" />
          </button>
        </div>
        <div className="db">
          {run.error ? <ErrorState compact error={run.error} /> : null}
          <div className="kv" style={{ display: 'grid', gridTemplateColumns: '200px 1fr', gap: '6px 12px', fontSize: 13 }}>
            {kv.map(([k, v]) => (
              <div key={k} style={{ display: 'contents' }}>
                <span className="faint">{k}</span>
                <span>{v}</span>
              </div>
            ))}
          </div>
          <h4 style={{ margin: '18px 0 8px' }}>Herramientas</h4>
          {tools.loading ? <Loading inline /> : null}
          {tools.error ? <ErrorState compact error={tools.error} onRetry={tools.reload} /> : null}
          {!tools.loading && !tools.error && !(tools.data ?? []).length ? <p className="faint">Este turno no usó herramientas.</p> : null}
          {(tools.data ?? []).map((t) => (
            <details key={t.id} className="card" style={{ padding: '8px 12px', marginBottom: 8 }}>
              <summary style={{ cursor: 'pointer', display: 'flex', gap: 8, alignItems: 'center' }}>
                <span className={`pill ${t.ok ? 'ok' : 'bad'}`}>{t.ok ? 'OK' : 'Error'}</span>
                <code>{t.tool}</code>
                <span className="faint" style={{ marginLeft: 'auto', fontSize: 12 }}>
                  {t.latency_ms != null ? `${fmt(t.latency_ms)} ms` : ''}
                </span>
              </summary>
              <div style={{ fontSize: 12.5, marginTop: 8 }}>
                <div className="faint">Argumentos</div>
                <pre style={{ whiteSpace: 'pre-wrap', margin: '4px 0 8px', fontSize: 12 }}>{JSON.stringify(t.args, null, 2)}</pre>
                {t.result_summary ? (
                  <>
                    <div className="faint">Resultado</div>
                    <div>{t.result_summary}</div>
                  </>
                ) : null}
              </div>
            </details>
          ))}
        </div>
      </aside>
    </div>
  );
}
