'use client';
// Alertas de supervisión (0455, Gabriel 6-dic-2026): conversaciones con el SLA vencido (el cliente espera respuesta de una
// persona más allá del SLA de su bandeja) y conversaciones que pasaron a humano y nadie tiene asignadas. Chip en la barra
// superior solo para admin y supervisión; se refresca cada minuto. Opcional: aviso del navegador cuando aparece un caso nuevo.
// Vigilante (0459, Gabriel 7-dic): mensajes sin respuesta, bloqueos de Nova, conversaciones cerradas sin contestar y
// problemas que encontró la auditoría con IA; cada uno con su motivo y «Marcar revisada».
// Asesor (0496, Gabriel 9-dic): el mismo chip, solo con las alertas de las conversaciones que tiene asignadas; sin
// «Marcar revisada» (eso queda para admin y supervisión).
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { Icon } from '../Icon';
import { ErrorState, Loading, Modal, SortTh, useToast, type SortDir } from '../ui';
import { fetchAlerts, resolveWatchdogEvent } from '@/lib/data/analytics';
import { errMsg, fmt } from '@/lib/format';
import { brandLabel, CHANNEL_LABEL } from '@/lib/labels';
import { useSession } from '@/lib/session';
import type { AlertItem, AlertsSnapshot } from '@/lib/types';

const NOTIFY_KEY = 'kenex.alerts.notify';
const wait = (s: number | null) => {
  if (s == null) return '—';
  const m = Math.round(s / 60);
  if (m < 60) return `${m} min`;
  const h = Math.floor(m / 60);
  return h < 24 ? `${h} h ${m % 60} min` : `${Math.floor(h / 24)} d ${h % 24} h`;
};
const KIND_LABEL: Record<AlertItem['kind'], string> = { sla: 'SLA vencido', sin_asignar: 'Sin asignar', vigilante: 'Vigilante' };
const EVENT_LABEL: Record<NonNullable<AlertItem['event_kind']>, string> = {
  sin_respuesta: 'Sin respuesta',
  bloqueo: 'Nova se bloqueó',
  cerrada_sin_responder: 'Cerrada sin contestar',
  auditoria: 'Revisión IA',
  cerrada_sin_atender: 'Cerrada sin atender',
  asesor_sin_responder: 'Asesor sin responder',
};
const label = (x: AlertItem) => (x.kind === 'vigilante' && x.event_kind ? EVENT_LABEL[x.event_kind] : KIND_LABEL[x.kind]);
const detailText = (x: AlertItem) =>
  x.detail?.resumen ?? x.detail?.problemas?.map((p) => p.detalle).join(' · ') ?? x.detail?.texto ?? '';

export function AlertsWidget() {
  const s = useSession();
  const router = useRouter();
  const enabled = s.status === 'ready' && (s.can('alertas') || s.can('conversaciones', 'edit'));
  const mine = !s.can('alertas');
  const [snap, setSnap] = useState<AlertsSnapshot | null>(null);
  const [err, setErr] = useState('');
  const [open, setOpen] = useState(false);
  const seen = useRef<Set<string> | null>(null);
  const load = useCallback(() => {
    if (!enabled) return;
    fetchAlerts(s.country).then(
      (r) => {
        setSnap(r);
        setErr('');
        const keys = r.items.map((x) => `${x.kind}:${x.id}`);
        if (seen.current) {
          const fresh = r.items.filter((x) => !seen.current!.has(`${x.kind}:${x.id}`));
          if (fresh.length && typeof Notification !== 'undefined' && Notification.permission === 'granted' && localStorage.getItem(NOTIFY_KEY) === '1') {
            const x = fresh[0];
            const n = new Notification(fresh.length > 1 ? `Kenex: ${fresh.length} conversaciones necesitan atención` : `Kenex: ${label(x)} · #${x.number}`, {
              body: fresh.length > 1 ? fresh.map((f) => `#${f.number} ${f.contact}`).join(', ') : `${x.contact} · esperando ${wait(x.wait_s)}`,
              tag: 'kenex-alerts',
            });
            n.onclick = () => {
              window.focus();
              router.push(`/inbox?c=${x.id}`);
            };
          }
        }
        seen.current = new Set(keys);
      },
      (e) => setErr(errMsg(e)),
    );
  }, [enabled, s.country, router]);
  useEffect(() => {
    seen.current = null;
    load();
    const t = window.setInterval(load, 60_000);
    return () => window.clearInterval(t);
  }, [load]);
  if (!enabled) return null;
  const items = snap?.items ?? [];
  const nSla = items.filter((x) => x.kind === 'sla').length;
  const nUn = items.filter((x) => x.kind === 'sin_asignar').length;
  const nVig = items.filter((x) => x.kind === 'vigilante').length;
  const tone = nSla ? 'bad' : nUn || nVig ? 'warn' : '';
  return (
    <>
      <button
        className={`fxbtn alertbtn ${tone}`}
        onClick={() => setOpen(true)}
        data-testid="alerts"
        aria-label={mine ? 'Alertas de tus conversaciones' : 'Alertas de atención'}
        title={
          mine
            ? items.length
              ? `${fmt(nSla)} de tus conversaciones con el SLA vencido · ${fmt(nVig)} del vigilante`
              : err
                ? `Alertas: ${err}`
                : 'Sin alertas en tus conversaciones asignadas'
            : items.length
              ? `${fmt(nSla)} con el SLA vencido · ${fmt(nUn)} sin asignar · ${fmt(nVig)} del vigilante`
              : err
                ? `Alertas: ${err}`
                : 'Sin alertas: nadie espera más del SLA, no hay conversaciones sin asignar y el vigilante no encontró problemas'
        }
      >
        <Icon name={items.length ? 'alert' : 'bell'} size="xs" />
        <span className="k">Alertas</span>
        <span className="v">{snap ? fmt(items.length) : '…'}</span>
      </button>
      {open ? <AlertsDialog snap={snap} err={err} reload={load} onClose={() => setOpen(false)} mine={mine} canReview={s.can('alertas', 'edit')} /> : null}
    </>
  );
}

function AlertsDialog({ snap, err, reload, onClose, mine, canReview }: { snap: AlertsSnapshot | null; err: string; reload: () => void; onClose: () => void; mine: boolean; canReview: boolean }) {
  const toast = useToast();
  const supported = typeof Notification !== 'undefined';
  const [notify, setNotify] = useState(() => supported && Notification.permission === 'granted' && localStorage.getItem(NOTIFY_KEY) === '1');
  async function toggleNotify() {
    if (!supported) return toast('Este navegador no permite avisos', 'err');
    if (notify) {
      localStorage.removeItem(NOTIFY_KEY);
      setNotify(false);
      return;
    }
    const p = Notification.permission === 'granted' ? 'granted' : await Notification.requestPermission();
    if (p !== 'granted') return toast('El navegador bloqueó los avisos: actívalos en la configuración del sitio', 'err');
    localStorage.setItem(NOTIFY_KEY, '1');
    setNotify(true);
    toast('Listo: te avisamos en este navegador cuando aparezca un caso nuevo');
  }
  type Col = 'alerta' | 'conv' | 'marca' | 'asesor' | 'espera';
  const [sort, setSort] = useState<{ key: Col; dir: SortDir }>({ key: 'espera', dir: 'desc' });
  const onSort = (k: Col) => setSort((x) => (x.key === k ? { key: k, dir: x.dir === 'asc' ? 'desc' : 'asc' } : { key: k, dir: k === 'espera' ? 'desc' : 'asc' }));
  const items = useMemo(() => {
    const val = (x: AlertItem): string | number => {
      if (sort.key === 'alerta') return label(x);
      if (sort.key === 'conv') return x.number ?? 0;
      if (sort.key === 'marca') return `${x.brand ?? ''} ${x.channel ?? ''}`;
      if (sort.key === 'asesor') return (x.assignee ?? '').toLocaleLowerCase('es');
      return x.wait_s ?? -1;
    };
    return [...(snap?.items ?? [])].sort((a, b) => {
      const va = val(a);
      const vb = val(b);
      const d = typeof va === 'number' && typeof vb === 'number' ? va - vb : String(va).localeCompare(String(vb), 'es');
      return (sort.dir === 'asc' ? d : -d) || (b.wait_s ?? 0) - (a.wait_s ?? 0);
    });
  }, [snap, sort]);
  const [done, setDone] = useState<Set<string>>(() => new Set());
  async function review(x: AlertItem) {
    if (!x.event_id) return;
    try {
      await resolveWatchdogEvent(x.event_id);
      setDone((d) => new Set(d).add(x.event_id!));
      reload();
    } catch (e) {
      toast(`No se pudo marcar: ${errMsg(e)}`, 'err');
    }
  }
  return (
    <Modal title={mine ? 'Alertas de tus conversaciones' : `Alertas de atención${items.length ? ` · ${fmt(items.length)}` : ''}`} onClose={onClose} width={1100}>
      {err ? <ErrorState compact error={err} onRetry={reload} /> : null}
      {!snap && !err ? <Loading inline /> : null}
      {snap ? (
        items.length ? (
          <div className="tbl-wrap al-wrap">
            <table className="t">
              <thead>
                <tr>
                  <SortTh k="alerta" label="Alerta" sort={sort} onSort={onSort} />
                  <SortTh k="conv" label="Conversación" sort={sort} onSort={onSort} />
                  <SortTh k="marca" label="Marca · canal" sort={sort} onSort={onSort} />
                  {mine ? null : <SortTh k="asesor" label="Asesor" sort={sort} onSort={onSort} />}
                  <SortTh k="espera" label="Esperando" sort={sort} onSort={onSort} right />
                </tr>
              </thead>
              <tbody>
                {items.filter((x) => !x.event_id || !done.has(x.event_id)).map((x) => (
                  <tr key={`${x.kind}:${x.id}`} style={{ cursor: 'default' }}>
                    <td className="al-what">
                      <span className={`pill ${x.kind === 'sla' || x.event_kind === 'cerrada_sin_responder' || x.event_kind === 'cerrada_sin_atender' || x.event_kind === 'asesor_sin_responder' ? 'bad' : 'warn'}`}>{label(x)}</span>
                      {x.kind === 'sla' ? <div className="faint" style={{ fontSize: 11 }}>SLA {fmt(x.sla_min ?? 15)} min</div> : null}
                      {x.kind === 'vigilante' ? (
                        <div style={{ fontSize: 11.5, marginTop: 3 }}>
                          {detailText(x)}
                          {x.event_action === 'traspaso' ? <span className="faint"> Se pasó a una persona.</span> : null}
                          {canReview ? (
                            <div>
                              <button type="button" className="btn sm ghost" style={{ marginTop: 4 }} onClick={() => review(x)}>
                                Marcar revisada
                              </button>
                            </div>
                          ) : null}
                        </div>
                      ) : null}
                    </td>
                    <td>
                      <Link href={`/inbox?c=${x.id}`} onClick={onClose}>
                        <b>#{x.number}</b> {x.contact}
                      </Link>
                    </td>
                    <td className="faint" style={{ fontSize: 12 }}>
                      {[x.brand ? brandLabel(x.brand) : null, x.channel ? CHANNEL_LABEL[x.channel] : null].filter(Boolean).join(' · ') || '—'}
                    </td>
                    {mine ? null : <td>{x.assignee ?? <span className="faint">Nadie</span>}</td>}
                    <td className="r tnum">{x.awaiting || x.kind !== 'sla' ? wait(x.wait_s) : '—'}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        ) : (
          <div className="faint" style={{ padding: '14px 4px' }}>
            {mine
              ? 'Todo en orden en tus conversaciones asignadas: ninguna espera más del SLA y el vigilante no encontró problemas.'
              : 'Todo en orden: nadie espera más del SLA, no hay conversaciones sin asignar y el vigilante no encontró problemas.'}
          </div>
        )
      ) : null}
      <div className="row" style={{ gap: 10, marginTop: 12, alignItems: 'center', flexWrap: 'wrap' }}>
        <button className={`btn sm${notify ? '' : ' pri'}`} onClick={toggleNotify} disabled={!supported}>
          <Icon name="bell" size="sm" /> {notify ? 'Dejar de avisarme en el navegador' : 'Avisarme en el navegador'}
        </button>
        <span className="faint" style={{ fontSize: 11.5, flex: 1, minWidth: 200 }}>
          Se revisa cada minuto. SLA vencido: el cliente espera respuesta de una persona más allá del SLA de su bandeja.{mine ? '' : ' Sin asignar: pasó a una persona y nadie la tiene.'} Vigilante: revisa cada conversación a los 3 min (mensajes sin respuesta, bloqueos de Nova, cerradas sin contestar y la revisión
          con IA de las respuestas con riesgo); primero reintenta con Nova y, si no se resuelve, la pasa a una persona.
        </span>
      </div>
    </Modal>
  );
}
