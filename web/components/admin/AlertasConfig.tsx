'use client';
// Alertas y SLA (0497): los tiempos que convierten algo en alerta, editables en un solo lugar.
import { useEffect, useState, type ReactNode } from 'react';
import { Icon } from '../Icon';
import { BrandTag, ErrorState, Loading, useToast } from '../ui';
import { useSession } from '@/lib/session';
import { useAsync } from '@/lib/hooks';
import { fetchAlertSettings, saveAlertSettings, type AlertSettings } from '@/lib/data/admin';
import { errMsg } from '@/lib/format';

interface Form {
  watchdog_enabled: boolean;
  watchdog_minutes: string;
  advisor_idle_minutes: string;
  advisor_inactive_release_minutes: string;
  followup_hours: string;
  followup_max: string;
  sla: Record<string, string>;
}
const toForm = (d: AlertSettings): Form => ({
  watchdog_enabled: d.watchdog_enabled,
  watchdog_minutes: String(d.watchdog_minutes),
  advisor_idle_minutes: String(d.advisor_idle_minutes),
  advisor_inactive_release_minutes: String(d.advisor_inactive_release_minutes),
  followup_hours: d.followup?.interval_hours.join(', ') ?? '',
  followup_max: d.followup ? String(d.followup.max_followups) : '',
  sla: Object.fromEntries(d.queues.map((q) => [q.id, q.sla_first_reply_min == null ? '' : String(q.sla_first_reply_min)])),
});

export function AlertasConfig({ tabs }: { tabs: ReactNode }) {
  const s = useSession();
  const toast = useToast();
  const st = useAsync(() => fetchAlertSettings(s.country), [s.country], null);
  const canEdit = s.can('configuracion', 'edit');
  const [f, setF] = useState<Form | null>(null);
  const [saving, setSaving] = useState(false);
  useEffect(() => {
    // eslint-disable-next-line react-hooks/set-state-in-effect -- load the stored values into the form
    if (st.data) setF(toForm(st.data));
  }, [st.data]);
  const d = st.data;
  const orig = d ? toForm(d) : null;
  const changed = !!(f && orig && JSON.stringify(f) !== JSON.stringify(orig));
  const save = async () => {
    if (!f || !d || !orig) return;
    setSaving(true);
    try {
      await saveAlertSettings(s.country, {
        watchdog_enabled: f.watchdog_enabled,
        watchdog_minutes: Number(f.watchdog_minutes),
        advisor_idle_minutes: Number(f.advisor_idle_minutes),
        advisor_inactive_release_minutes: Number(f.advisor_inactive_release_minutes),
        ...(f.followup_hours !== orig.followup_hours || f.followup_max !== orig.followup_max
          ? { followup: { interval_hours: f.followup_hours.split(/[\s,;]+/).filter(Boolean).map(Number), max_followups: Number(f.followup_max) } }
          : {}),
        queues: d.queues.filter((q) => f.sla[q.id] !== orig.sla[q.id]).map((q) => ({ id: q.id, sla_first_reply_min: f.sla[q.id] === '' ? null : Number(f.sla[q.id]) })),
      });
      toast('Tiempos guardados');
      st.reload();
    } catch (e) {
      toast(`No se pudo guardar: ${errMsg(e)}`, 'err');
    } finally {
      setSaving(false);
    }
  };
  const set = (k: keyof Omit<Form, 'sla'>, v: string | boolean) => setF((x) => (x ? { ...x, [k]: v } : x));
  return (
    <div className="page ac" data-testid="alertas-config">
      <div className="ph-title">
        <div>
          <h2>Configuración</h2>
          <p>En qué tiempo algo ya es una alerta. Lo que se guarda aquí rige de inmediato para el chip «Alertas», el vigilante y el reparto.</p>
        </div>
        {canEdit ? (
          <div className="row" style={{ gap: 8 }}>
            {changed ? (
              <button type="button" className="btn sm" onClick={() => orig && setF(orig)} disabled={saving}>
                Descartar
              </button>
            ) : null}
            <button type="button" className="btn pri" onClick={save} disabled={saving || !changed}>
              {saving ? 'Guardando…' : 'Guardar'}
            </button>
          </div>
        ) : null}
      </div>
      {tabs}
      {st.error ? <ErrorState error={st.error} onRetry={st.reload} /> : null}
      {st.loading && !d ? <Loading /> : null}
      {d && f ? (
        <>
          <section className="card ac-card">
            <div className="card-h">
              <h3 style={{ flex: 1 }}>SLA de primera respuesta por cola</h3>
              <span className="pill bad">Alerta: SLA vencido</span>
            </div>
            <p className="faint ac-help">
              Cuando una conversación pasa a una persona, el cliente espera respuesta. Si espera más que el SLA de su cola, aparece en «Alertas» como SLA vencido
              y cuenta fuera del SLA en Analítica. Vacío = {d.default_sla} min.
            </p>
            <table className="t ac-t">
              <thead>
                <tr>
                  <th>Cola</th>
                  <th>Marca</th>
                  <th className="r">Minutos</th>
                </tr>
              </thead>
              <tbody>
                {d.queues.map((q) => (
                  <tr key={q.id}>
                    <td>
                      <b>{q.name}</b>
                    </td>
                    <td>{q.brand ? <BrandTag brand={q.brand} /> : <span className="faint">Todas</span>}</td>
                    <td className="r">
                      <span className="inact-in" style={{ justifyContent: 'flex-end' }}>
                        <input
                          className="inp"
                          type="number"
                          min={1}
                          max={1440}
                          placeholder={String(d.default_sla)}
                          value={f.sla[q.id] ?? ''}
                          onChange={(e) => setF((x) => (x ? { ...x, sla: { ...x.sla, [q.id]: e.target.value } } : x))}
                          disabled={!canEdit}
                          aria-label={`SLA de ${q.name} en minutos`}
                        />
                        min
                      </span>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </section>

          <section className="card ac-card">
            <div className="card-h">
              <h3 style={{ flex: 1 }}>Vigilante</h3>
              <span className="pill warn">Alerta: Vigilante</span>
            </div>
            <div className="inact-grid">
              <label className="fld">
                <span>Revisa cada conversación sin respuesta a los</span>
                <span className="inact-in">
                  <input className="inp" type="number" min={1} max={60} value={f.watchdog_minutes} onChange={(e) => set('watchdog_minutes', e.target.value)} disabled={!canEdit || !f.watchdog_enabled} />
                  min
                </span>
                <small className="faint">Mensajes sin respuesta, bloqueos de Nova y conversaciones cerradas sin contestar. Primero reintenta con Nova y, si no se resuelve, la pasa a una persona y alerta.</small>
              </label>
              <label className="fld">
                <span>Estado</span>
                <span className="inact-in">
                  <label className="switch">
                    <input type="checkbox" checked={f.watchdog_enabled} onChange={(e) => set('watchdog_enabled', e.target.checked)} disabled={!canEdit} />
                    <span>{f.watchdog_enabled ? 'Encendido' : 'Apagado'}</span>
                  </label>
                </span>
                <small className="faint">Apagado, no revisa ni genera alertas nuevas del vigilante (las de SLA siguen).</small>
              </label>
            </div>
          </section>

          <section className="card ac-card">
            <div className="card-h">
              <h3 style={{ flex: 1 }}>Asesores</h3>
              <span className="pill bad">Alerta: Asesor sin responder</span>
            </div>
            <div className="inact-grid">
              <label className="fld">
                <span>Aviso a todo el equipo cuando un asesor no responde en</span>
                <span className="inact-in">
                  <input className="inp" type="number" min={5} max={480} value={f.advisor_idle_minutes} onChange={(e) => set('advisor_idle_minutes', e.target.value)} disabled={!canEdit} />
                  min
                </span>
                <small className="faint">Sale un aviso emergente con el asesor y la conversación, para reasignarla.</small>
              </label>
              <label className="fld">
                <span>Devolver al reparto las conversaciones de quien no escribe en ningún chat en</span>
                <span className="inact-in">
                  <input className="inp" type="number" min={0} max={480} value={f.advisor_inactive_release_minutes} onChange={(e) => set('advisor_inactive_release_minutes', e.target.value)} disabled={!canEdit} />
                  min
                </span>
                <small className="faint">{Number(f.advisor_inactive_release_minutes) === 0 ? 'Apagado.' : 'Solo cuenta dentro del horario de atención. 0 = apagado. Es el mismo ajuste que en Reparto.'}</small>
              </label>
            </div>
          </section>
          <section className="card ac-card">
            <div className="card-h">
              <h3 style={{ flex: 1 }}>Posponer con seguimiento</h3>
            </div>
            <div className="inact-grid">
              <label className="fld">
                <span>Opciones de «cada cuánto» que elige el asesor</span>
                <span className="inact-in">
                  <input className="inp" inputMode="numeric" value={f.followup_hours} onChange={(e) => set('followup_hours', e.target.value)} disabled={!canEdit} placeholder="24, 42, 72" />
                  h
                </span>
                <small className="faint">Horas separadas por coma, de menor a mayor (hasta 6 opciones, máximo 168 h).</small>
              </label>
              <label className="fld">
                <span>Seguimientos como máximo</span>
                <span className="inact-in">
                  <input className="inp" type="number" min={1} max={10} value={f.followup_max} onChange={(e) => set('followup_max', e.target.value)} disabled={!canEdit} />
                  envíos
                </span>
                <small className="faint">Si el cliente responde antes, los que faltan se cancelan. Después del último, la conversación vuelve a la bandeja del asesor.</small>
              </label>
            </div>
          </section>
          <p className="faint" style={{ fontSize: 12 }}>
            <Icon name="info" size="xs" /> «Sin asignar» es alerta en cuanto una conversación pasa a una persona y nadie la tiene: no tiene tiempo de espera.
          </p>
        </>
      ) : null}
    </div>
  );
}
