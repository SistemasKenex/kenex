'use client';
// «Campañas de WhatsApp» (0487–0488): plantilla + audiencia + variables + envío; la aprueba otra persona y al aprobar se
// congela la lista de destinatarios con sus exclusiones. El envío lo hace el motor (cron cada minuto) fuera del horario
// sin envíos; los estados llegan por el webhook de Meta y las respuestas quedan ligadas a la campaña.
import Link from 'next/link';
import { useEffect, useMemo, useState } from 'react';
import { Icon } from '../Icon';
import { BrandTag, Empty, ErrorState, Modal, SkeletonRows, useToast } from '../ui';
import { VarsForm, WaPreview, previewOf } from './PlantillasView';
import { useSession } from '@/lib/session';
import { useAsync } from '@/lib/hooks';
import { normalizePhone } from '@/lib/data/contacts';
import {
  AUTO_SKIP,
  NOTICE_SKIP,
  NOTICE_STATUS,
  fetchAutoSends,
  fetchOrderNotify,
  setOrderNotify,
  CAMPAIGN_STATUS,
  CATEGORY_LABEL,
  RECIPIENT_STATUS,
  SKIP_LABEL,
  approveCampaign,
  campaignAction,
  fetchCampaignSettings,
  fetchCampaignStats,
  fetchCampaigns,
  fetchProfileNames,
  fetchRecipients,
  fetchTemplates,
  fetchWaAccounts,
  previewAudience,
  requiredVars,
  saveCampaign,
  saveCampaignSettings,
  submitCampaign,
  type AudienceDef,
  type AutoSend,
  type AutoSendKey,
  type AudiencePreview,
  type Campaign,
  type CampaignSettings,
  type VarBinding,
  type WaAccount,
  type WaTemplate,
} from '@/lib/data/campaigns';
import { fetchStages, type StageWithPipeline } from '@/lib/data/stages';
import { fetchLabelDefs, type LabelDef } from '@/lib/data/roles';
import { VERTICAL_SHORT } from '@/lib/labels';
import { dateTime, errMsg, fmt, usd } from '@/lib/format';

export function CampanasView() {
  const s = useSession();
  const [tab, setTab] = useState<'list' | 'settings' | 'notices'>('list');
  const list = useAsync(() => fetchCampaigns(s.country), [s.country], [], s.status === 'ready');
  const names = useAsync(
    () => fetchProfileNames([...new Set((list.data ?? []).flatMap((c) => [c.created_by, c.approved_by].filter(Boolean) as string[]))]),
    [list.data],
    {},
    !!list.data,
  );
  const [open, setOpen] = useState<string | null>(null);
  const [editing, setEditing] = useState<Campaign | 'new' | null>(null);
  const rows = (list.data ?? []).filter((c) => s.brand === 'all' || c.brand === s.brand);
  const toApprove = rows.filter((c) => c.status === 'pending_approval' && c.created_by !== s.userId).length;
  const current = rows.find((c) => c.id === open) ?? null;

  // live while something is going out
  useEffect(() => {
    if (!rows.some((c) => c.status === 'sending' || c.status === 'scheduled')) return;
    const t = setInterval(list.reload, 15000);
    return () => clearInterval(t);
  }, [rows, list.reload]);

  return (
    <div className="page">
      <div className="ph-title">
        <div>
          <h2>Campañas de WhatsApp</h2>
          <p>
            Envíos masivos con plantillas aprobadas por Meta. Cada campaña la aprueba una persona distinta a quien la crea; se respetan las bajas, el horario sin
            envíos y la frecuencia máxima por cliente.
          </p>
        </div>
        {s.can('campanas', 'create') ? (
          <button className="btn pri" onClick={() => setEditing('new')}>
            <Icon name="plus" size="sm" />
            Nueva campaña
          </button>
        ) : null}
      </div>
      <div className="tabs" role="tablist" style={{ marginBottom: 12, padding: 0 }}>
        <button role="tab" aria-selected={tab === 'list'} onClick={() => setTab('list')}>
          Campañas
          {toApprove ? <span className="n warn">{toApprove} por aprobar</span> : null}
        </button>
        <button role="tab" aria-selected={tab === 'settings'} onClick={() => setTab('settings')}>
          Reglas de envío
        </button>
        <button role="tab" aria-selected={tab === 'notices'} onClick={() => setTab('notices')}>
          Automáticos
        </button>
      </div>
      {tab === 'notices' ? (
        <>
          <AutoSendsCard />
          <NoticesCard />
        </>
      ) : tab === 'settings' ? (
        <SettingsCard />
      ) : (
        <section className="card">
          {list.error ? <ErrorState error={`No se pudieron cargar: ${list.error}`} onRetry={list.reload} /> : null}
          {list.loading && !list.data?.length ? <SkeletonRows n={4} /> : null}
          {!list.loading && !list.error && !rows.length ? (
            <Empty
              icon="send"
              title="Aún no hay campañas"
              action={s.can('campanas', 'create') ? <button className="btn sm" onClick={() => setEditing('new')}>Crear la primera</button> : undefined}
            >
              Por ejemplo, avisar de una promoción a quienes preguntaron por un producto en los últimos 90 días.
            </Empty>
          ) : null}
          {rows.length ? (
            <div className="tbl-wrap">
              <table className="t mcards">
                <thead>
                  <tr>
                    <th>Campaña</th>
                    <th>Marca</th>
                    <th>Estado</th>
                    <th>Destinatarios</th>
                    <th>Costo</th>
                    <th>Creada</th>
                  </tr>
                </thead>
                <tbody>
                  {rows.map((c) => (
                    <tr key={c.id} onClick={() => setOpen(c.id)} style={{ cursor: 'pointer' }}>
                      <td data-label="Campaña" style={{ whiteSpace: 'normal', minWidth: 200 }}>
                        <b>{c.name}</b>
                        <div className="faint" style={{ fontSize: 12 }}>
                          <code>{c.template?.name ?? 'sin plantilla'}</code>
                          {c.scheduled_at && c.status === 'scheduled' ? ` · sale ${dateTime(c.scheduled_at)}` : ''}
                        </div>
                      </td>
                      <td data-label="Marca">
                        <BrandTag brand={c.brand} />
                      </td>
                      <td data-label="Estado">
                        <span className={`pill ${CAMPAIGN_STATUS[c.status].cls}`}>{CAMPAIGN_STATUS[c.status].label}</span>
                      </td>
                      <td data-label="Destinatarios" className="tnum">
                        {c.audience?.estimated_count != null ? fmt(c.audience.estimated_count) : '—'}
                      </td>
                      <td data-label="Costo" className="tnum faint">
                        {c.actual_cost_usd ? usd(c.actual_cost_usd) : c.est_cost_usd ? `≈ ${usd(c.est_cost_usd)}` : '—'}
                      </td>
                      <td data-label="Creada" className="faint" style={{ fontSize: 12.5 }}>
                        {dateTime(c.created_at)}
                        <div>{names.data?.[c.created_by] ?? ''}</div>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          ) : null}
        </section>
      )}
      {current ? (
        <CampaignDetail
          c={current}
          names={names.data ?? {}}
          onClose={() => setOpen(null)}
          onEdit={() => (setOpen(null), setEditing(current))}
          onChanged={list.reload}
        />
      ) : null}
      {editing ? (
        <CampaignWizard
          campaign={editing === 'new' ? null : editing}
          onClose={() => setEditing(null)}
          onSaved={(id) => {
            setEditing(null);
            list.reload();
            setOpen(id);
          }}
        />
      ) : null}
    </div>
  );
}

// ─────────────────────────── detalle ───────────────────────────
function CampaignDetail({ c, names, onClose, onEdit, onChanged }: { c: Campaign; names: Record<string, string>; onClose: () => void; onEdit: () => void; onChanged: () => void }) {
  const s = useSession();
  const toast = useToast();
  const [filter, setFilter] = useState('all');
  const live = c.status === 'sending' || c.status === 'scheduled';
  const stats = useAsync(() => fetchCampaignStats(c.id), [c.id, c.status, c.actual_cost_usd], null);
  const recips = useAsync(() => fetchRecipients(c.id, filter), [c.id, filter, c.status], []);
  const [busy, setBusy] = useState(false);
  const [reason, setReason] = useState('');
  const [rejecting, setRejecting] = useState(false);
  const mine = c.created_by === s.userId;
  const canApprove = s.can('campanas', 'approve');
  const canEdit = s.can('campanas', 'edit');

  useEffect(() => {
    if (!live) return;
    const t = setInterval(() => (stats.reload(), recips.reload()), 10000);
    return () => clearInterval(t);
  }, [live, stats, recips]);

  const run = async (fn: () => Promise<unknown>, ok: string) => {
    setBusy(true);
    try {
      await fn();
      toast(ok);
      onChanged();
      stats.reload();
      recips.reload();
    } catch (e) {
      toast(errMsg(e), 'err');
    } finally {
      setBusy(false);
    }
  };
  const st = stats.data;
  const pct = (n: number, d: number) => (d ? `${Math.round((n / d) * 100)} %` : '—');

  return (
    <Modal title={c.name} onClose={onClose} width={900}>
      <div className="row" style={{ gap: 8, flexWrap: 'wrap', marginBottom: 12 }}>
        <span className={`pill ${CAMPAIGN_STATUS[c.status].cls}`}>{CAMPAIGN_STATUS[c.status].label}</span>
        <BrandTag brand={c.brand} />
        <span className="faint" style={{ fontSize: 12.5 }}>
          Plantilla <code>{c.template?.name}</code> · creada por {names[c.created_by] ?? '—'}
          {c.approved_by ? ` · aprobada por ${names[c.approved_by] ?? '—'} ${dateTime(c.approved_at)}` : ''}
        </span>
      </div>
      {c.rejection_reason && c.status === 'draft' ? <div className="note warn">Devuelta: {c.rejection_reason}</div> : null}
      {c.paused_reason && c.status === 'paused' ? <div className="note warn">Pausada: {c.paused_reason}</div> : null}
      {c.status === 'pending_approval' && mine ? <div className="note">Esperando la aprobación de otra persona con permiso para aprobar campañas.</div> : null}

      {st && st.total ? (
        <>
          <div className="kpis camp-kpis">
            <Kpi k="Destinatarios" v={fmt(st.total - st.skipped)} d={st.skipped ? `${fmt(st.skipped)} excluidos` : 'sin exclusiones'} />
            <Kpi k="Enviados" v={fmt(st.sent)} d={st.queued ? `${fmt(st.queued)} en cola` : ' '} />
            <Kpi k="Entregados" v={fmt(st.delivered)} d={pct(st.delivered, st.sent)} />
            <Kpi k="Leídos" v={fmt(st.read)} d={pct(st.read, st.delivered)} />
            <Kpi k="Respondieron" v={fmt(st.replied)} d={pct(st.replied, st.delivered)} />
            <Kpi k="Costo" v={usd(st.cost_usd)} d={st.failed ? `${fmt(st.failed)} fallidos · ${fmt(st.opted_out)} bajas` : `${fmt(st.opted_out)} bajas`} />
          </div>
          {Object.keys(st.skipped_by).length || Object.keys(st.failed_by).length ? (
            <div className="camp-why">
              {Object.entries(st.skipped_by).map(([k, n]) => (
                <span key={k} className="pill line">
                  {SKIP_LABEL[k] ?? k}: {fmt(n)}
                </span>
              ))}
              {Object.entries(st.failed_by).map(([k, n]) => (
                <span key={k} className="pill bad" title={k}>
                  {k.length > 60 ? `${k.slice(0, 60)}…` : k}: {fmt(n)}
                </span>
              ))}
            </div>
          ) : null}
          <div className="row" style={{ gap: 8, margin: '12px 0 6px' }}>
            <div className="seg" role="group" aria-label="Filtrar destinatarios">
              {[
                ['all', 'Todos'],
                ['read', 'Leídos'],
                ['replied', 'Respondieron'],
                ['failed', 'Fallidos'],
                ['skipped', 'Excluidos'],
              ].map(([k, l]) => (
                <button key={k} aria-pressed={filter === k} onClick={() => setFilter(k)}>
                  {l}
                </button>
              ))}
            </div>
          </div>
          <div className="tbl-wrap" style={{ maxHeight: 300, overflow: 'auto' }}>
            <table className="t">
              <thead>
                <tr>
                  <th>Cliente</th>
                  <th>Estado</th>
                  <th>Detalle</th>
                  <th aria-label="Conversación" />
                </tr>
              </thead>
              <tbody>
                {(recips.data ?? []).map((r) => (
                  <tr key={r.id}>
                    <td>
                      {r.contact?.name ?? '—'}
                      <div className="faint tnum" style={{ fontSize: 12 }}>
                        {r.phone_e164}
                      </div>
                    </td>
                    <td>
                      <span className={`pill ${r.status === 'failed' ? 'bad' : r.status === 'replied' ? 'ok' : r.status === 'skipped' || r.status === 'opted_out' ? 'line' : ''}`}>
                        {RECIPIENT_STATUS[r.status] ?? r.status}
                      </span>
                    </td>
                    <td className="faint" style={{ fontSize: 12.5, whiteSpace: 'normal' }}>
                      {r.status === 'skipped' ? SKIP_LABEL[r.skip_reason ?? ''] ?? r.skip_reason : r.error_es ?? (r.read_at ? `Leído ${dateTime(r.read_at)}` : r.sent_at ? `Enviado ${dateTime(r.sent_at)}` : '')}
                    </td>
                    <td>
                      {r.conversation_id ? (
                        <a className="btn xs" href={`/inbox?c=${r.conversation_id}`}>
                          <Icon name="msg" size="xs" />
                          Chat
                        </a>
                      ) : null}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </>
      ) : (
        <AudienceSummary c={c} />
      )}

      {rejecting ? (
        <div className="fld" style={{ marginTop: 12 }}>
          <label htmlFor="cd-r">¿Qué hay que corregir?</label>
          <input id="cd-r" value={reason} onChange={(e) => setReason(e.target.value)} autoFocus placeholder="Ej.: cambia la audiencia a solo clientes de los últimos 60 días" />
        </div>
      ) : null}
      <div className="modal-f">
        {c.status === 'draft' && canEdit ? (
          <>
            {s.can('campanas', 'delete') ? (
              <button className="btn danger" style={{ marginRight: 'auto' }} disabled={busy} onClick={() => run(() => campaignAction(c.id, 'delete'), 'Borrador eliminado').then(onClose)}>
                <Icon name="trash" size="sm" />
                Eliminar
              </button>
            ) : null}
            <button className="btn" onClick={onEdit}>
              <Icon name="edit" size="sm" />
              Editar
            </button>
            <button className="btn pri" disabled={busy} onClick={() => run(() => submitCampaign(c.id), 'Enviada a aprobación')}>
              <Icon name="send" size="sm" />
              Enviar a aprobación
            </button>
          </>
        ) : null}
        {c.status === 'pending_approval' ? (
          <>
            {canEdit ? (
              <button className="btn" style={{ marginRight: 'auto' }} disabled={busy} onClick={() => run(() => campaignAction(c.id, 'back_to_draft'), 'Devuelta a borrador')}>
                Volver a borrador
              </button>
            ) : null}
            {canApprove && !mine ? (
              rejecting ? (
                <button className="btn danger" disabled={busy || !reason.trim()} onClick={() => run(() => campaignAction(c.id, 'reject', reason), 'Devuelta con comentarios').then(() => setRejecting(false))}>
                  Devolver con este comentario
                </button>
              ) : (
                <>
                  <button className="btn" onClick={() => setRejecting(true)}>
                    Devolver
                  </button>
                  <button
                    className="btn pri"
                    disabled={busy}
                    onClick={() =>
                      run(async () => {
                        const r = await approveCampaign(c.id);
                        toast(`Aprobada: ${fmt(r.recipients)} destinatarios, ${fmt(r.skipped)} excluidos`);
                      }, c.send_mode === 'now' ? 'Sale en el próximo minuto' : 'Programada')
                    }
                  >
                    <Icon name="check" size="sm" />
                    Aprobar y {c.send_mode === 'now' ? 'enviar' : 'programar'}
                  </button>
                </>
              )
            ) : null}
          </>
        ) : null}
        {(c.status === 'scheduled' || c.status === 'sending') && (canEdit || canApprove) ? (
          <>
            {c.status === 'scheduled' && canEdit ? (
              <button className="btn" style={{ marginRight: 'auto' }} disabled={busy} onClick={() => run(() => campaignAction(c.id, 'back_to_draft'), 'Devuelta a borrador')}>
                Volver a borrador
              </button>
            ) : null}
            <button className="btn" disabled={busy} onClick={() => run(() => campaignAction(c.id, 'pause'), 'Pausada')}>
              <Icon name="pause" size="sm" />
              Pausar
            </button>
            <button className="btn danger" disabled={busy} onClick={() => run(() => campaignAction(c.id, 'cancel'), 'Cancelada: no se envía lo que faltaba')}>
              Cancelar envío
            </button>
          </>
        ) : null}
        {c.status === 'paused' ? (
          <>
            {canEdit || canApprove ? (
              <button className="btn danger" style={{ marginRight: 'auto' }} disabled={busy} onClick={() => run(() => campaignAction(c.id, 'cancel'), 'Cancelada')}>
                Cancelar envío
              </button>
            ) : null}
            {canApprove ? (
              <button className="btn pri" disabled={busy} onClick={() => run(() => campaignAction(c.id, 'resume'), 'Reanudada')}>
                <Icon name="play" size="sm" />
                Reanudar
              </button>
            ) : null}
          </>
        ) : null}
        <button className="btn" onClick={onClose}>
          Cerrar
        </button>
      </div>
    </Modal>
  );
}

function Kpi({ k, v, d }: { k: string; v: string; d: string }) {
  return (
    <div className="kpi">
      <div className="k">{k}</div>
      <div className="v">{v}</div>
      <div className="d">{d}</div>
    </div>
  );
}

function AudienceSummary({ c }: { c: Campaign }) {
  const pv = useAsync(() => previewAudience(c.country, c.brand, c.audience?.definition ?? {}), [c.id], null);
  return (
    <div className="card" style={{ padding: 12 }}>
      <b>Audiencia hoy</b>
      {pv.loading ? <p className="faint">Contando…</p> : pv.data ? <PreviewNumbers p={pv.data} /> : pv.error ? <p className="faint">{pv.error}</p> : null}
      <p className="hint" style={{ marginTop: 6 }}>
        La lista se congela al aprobar: quien se dé de baja antes no la recibe.
      </p>
    </div>
  );
}

function PreviewNumbers({ p }: { p: AudiencePreview }) {
  return (
    <div className="aud-prev">
      <div className="aud-big">
        <span className="tnum">{fmt(p.eligible)}</span> la reciben
        <span className="faint">
          {' '}
          de {fmt(p.total)} · ≈ {usd(p.est_cost_usd)}
          {p.cost_per_msg ? ` (${usd(p.cost_per_msg, 3)} c/u)` : ''}
        </span>
      </div>
      {Object.keys(p.excluded).length ? (
        <ul className="aud-ex">
          {Object.entries(p.excluded)
            .sort((a, b) => b[1] - a[1])
            .map(([k, n]) => (
              <li key={k}>
                <span>{SKIP_LABEL[k] ?? k}</span>
                <span className="tnum">−{fmt(n)}</span>
              </li>
            ))}
        </ul>
      ) : null}
      {p.sample.length ? (
        <div className="faint" style={{ fontSize: 12 }}>
          Ej.: {p.sample.map((x) => x.name || x.phone).join(', ')}
        </div>
      ) : null}
    </div>
  );
}

// ─────────────────────────── asistente ───────────────────────────
const DAYS = [
  [30, 'Últimos 30 días'],
  [90, 'Últimos 90 días'],
  [180, 'Últimos 6 meses'],
  [365, 'Último año'],
  [0, 'Cualquier fecha'],
] as const;

function CampaignWizard({ campaign, onClose, onSaved }: { campaign: Campaign | null; onClose: () => void; onSaved: (id: string) => void }) {
  const s = useSession();
  const toast = useToast();
  const [step, setStep] = useState(0);
  const accounts = useAsync(() => fetchWaAccounts(s.country), [s.country], []);
  const templates = useAsync(() => fetchTemplates(s.country), [s.country], []);
  const stages = useAsync(() => fetchStages(s.country), [s.country], []);
  const labels = useAsync(() => fetchLabelDefs(s.country), [s.country], []);
  const accs: WaAccount[] = (accounts.data ?? []).filter((a) => !s.allowedBrands || (a.brand && s.allowedBrands.includes(a.brand)));

  const [name, setName] = useState(campaign?.name ?? '');
  const [objective, setObjective] = useState(campaign?.objective ?? 'sales');
  const [accSel, setAcc] = useState(campaign?.channel_account_id ?? '');
  const [openedAt] = useState(() => Date.now());
  const [tplId, setTplId] = useState(campaign?.template_id ?? '');
  const [bind, setBind] = useState<Record<string, VarBinding>>(() => (campaign?.var_bindings ?? {}) as Record<string, VarBinding>);
  // values that are the same for everyone (image, coupon, offer end, location…): {value} in var_bindings
  const [fixed, setFixed] = useState<Record<string, string>>(() =>
    Object.fromEntries(
      Object.entries((campaign?.var_bindings ?? {}) as Record<string, { source?: string; value?: string }>)
        .filter(([, b]) => !b.source)
        .map(([k, b]) => [k, k === 'lto_expires' && b.value ? toLocalInput(b.value) : (b.value ?? '')]),
    ),
  );
  const [aud, setAud] = useState<AudienceDef>(() => campaign?.audience?.definition ?? { brand_only: true, verticals: [], stages: [], labels: [], last_contact_days: 90 });
  const [useList, setUseList] = useState(() => !!campaign?.audience?.definition?.phones?.length);
  const [phonesText, setPhonesText] = useState(() => (campaign?.audience?.definition?.phones ?? []).join('\n'));
  const [mode, setMode] = useState<'now' | 'scheduled'>(campaign?.send_mode === 'scheduled' ? 'scheduled' : 'now');
  const [when, setWhen] = useState(() => (campaign?.scheduled_at ? toLocalInput(campaign.scheduled_at) : ''));
  const [maxR, setMaxR] = useState(campaign?.max_recipients ? String(campaign.max_recipients) : '');
  const [busy, setBusy] = useState(false);

  // default number: the only one, or the one of the brand selected at the top
  const acc = accSel || (accs.length === 1 ? accs[0].id : s.brand !== 'all' ? (accs.find((a) => a.brand === s.brand)?.id ?? '') : '');

  const account = accs.find((a) => a.id === acc) ?? null;
  const tpls = (templates.data ?? []).filter((t) => t.channel_account_id === acc && t.status === 'approved');
  const tpl: WaTemplate | null = tpls.find((t) => t.id === tplId) ?? null;
  const specs = tpl ? requiredVars(tpl) : [];
  const keys = specs.filter((v) => v.kind === 'text');
  const fixedSpecs = specs.filter((v) => v.kind !== 'text');
  const phones = useMemo(
    () =>
      phonesText
        .split(/[\n,;]+/)
        .map((x) => x.replace(/[^\d+]/g, ''))
        .filter((x) => x.length >= 8)
        .map((x) => normalizePhone(x, s.country).e164 ?? x),
    [phonesText, s.country],
  );
  const def: AudienceDef = useList ? { phones, brand_only: true } : { ...aud, phones: [], last_contact_days: aud.last_contact_days || null };

  // live audience count
  const [pv, setPv] = useState<AudiencePreview | null>(null);
  const [pvErr, setPvErr] = useState<string | null>(null);
  const defKey = JSON.stringify(def);
  useEffect(() => {
    if (step !== 1 || !account) return;
    let live = true;
    const t = setTimeout(() => {
      previewAudience(s.country, account.brand, def)
        .then((p) => live && (setPv(p), setPvErr(null)))
        .catch((e) => live && setPvErr(errMsg(e)));
    }, 400);
    return () => {
      live = false;
      clearTimeout(t);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [defKey, step, account?.id, s.country]);

  const sampleVars: Record<string, string> = {
    ...fixed,
    ...Object.fromEntries(
      keys.map(({ key: k }) => {
        const b = bind[k];
        return [k, !b ? '' : b.source === 'fixed' ? (b.value ?? '') : b.source === 'contact.first_name' ? 'María' : 'María Pérez'];
      }),
    ),
  };
  const varsOk =
    keys.every(({ key: k }) => bind[k] && (bind[k].source !== 'fixed' || (bind[k].value ?? '').trim())) &&
    fixedSpecs.every((v) => v.optional || (fixed[v.key] ?? '').trim());
  const stepOk = [
    !!name.trim() && !!acc && !!tpl && varsOk,
    useList ? phones.length > 0 : true,
    mode === 'now' || (!!when && new Date(when).getTime() > openedAt),
  ];

  const save = async (andSubmit: boolean) => {
    setBusy(true);
    try {
      const id = await saveCampaign({
        id: campaign?.id ?? null,
        country: s.country,
        name: name.trim(),
        objective,
        channel_account_id: acc,
        template_id: tplId,
        var_bindings: {
          ...Object.fromEntries(keys.filter((v) => bind[v.key]).map((v) => [v.key, bind[v.key]])),
          ...Object.fromEntries(
            fixedSpecs.filter((v) => (fixed[v.key] ?? '').trim()).map((v) => [v.key, { value: v.kind === 'datetime' ? new Date(fixed[v.key]).toISOString() : fixed[v.key].trim() }]),
          ),
        },
        audience: def,
        send_mode: mode,
        scheduled_at: mode === 'scheduled' ? new Date(when).toISOString() : null,
        max_recipients: maxR ? Number(maxR) : null,
      });
      if (andSubmit) await submitCampaign(id);
      toast(andSubmit ? 'Enviada a aprobación' : 'Borrador guardado');
      onSaved(id);
    } catch (e) {
      toast(errMsg(e), 'err');
    } finally {
      setBusy(false);
    }
  };

  const toggleIn = (k: 'verticals' | 'stages' | 'labels', v: string) =>
    setAud((a) => ({ ...a, [k]: (a[k] ?? []).includes(v) ? (a[k] ?? []).filter((x) => x !== v) : [...(a[k] ?? []), v] }));
  const visibleStages = (stages.data ?? []).filter((st: StageWithPipeline) => !aud.verticals?.length || aud.verticals.includes(st.pipeline.vertical));

  return (
    <Modal title={campaign ? `Editar «${campaign.name}»` : 'Nueva campaña'} onClose={onClose} width={940}>
      <ol className="wiz-steps">
        {['Mensaje', 'Audiencia', 'Envío', 'Revisión'].map((l, i) => (
          <li key={l} className={i === step ? 'on' : i < step ? 'done' : ''}>
            <button type="button" onClick={() => i < step && setStep(i)} disabled={i > step}>
              <span>{i + 1}</span>
              {l}
            </button>
          </li>
        ))}
      </ol>

      {step === 0 ? (
        <div className="tpl-grid">
          <div className="form-grid">
            <div className="fld full">
              <label htmlFor="cw-n">Nombre de la campaña</label>
              <input id="cw-n" value={name} onChange={(e) => setName(e.target.value)} maxLength={80} placeholder="Navidad 2026 · clientes Cashea" autoFocus />
            </div>
            <div className="fld">
              <label htmlFor="cw-a">Número que envía</label>
              <select id="cw-a" className="sel" value={acc} onChange={(e) => (setAcc(e.target.value), setTplId(''))}>
                <option value="">Elige…</option>
                {accs.map((a) => (
                  <option key={a.id} value={a.id}>
                    {a.name}
                  </option>
                ))}
              </select>
            </div>
            <div className="fld">
              <label htmlFor="cw-o">Objetivo</label>
              <select id="cw-o" className="sel" value={objective} onChange={(e) => setObjective(e.target.value)}>
                <option value="sales">Vender</option>
                <option value="reactivation">Reactivar clientes</option>
                <option value="launch">Lanzamiento</option>
                <option value="info">Informar</option>
              </select>
            </div>
            <div className="fld full">
              <label htmlFor="cw-t">Plantilla aprobada</label>
              <select id="cw-t" className="sel" value={tplId} onChange={(e) => (setTplId(e.target.value), setBind({}), setFixed({}))} disabled={!acc}>
                <option value="">{acc ? (tpls.length ? 'Elige…' : 'Ese número no tiene plantillas aprobadas') : 'Primero elige el número'}</option>
                {tpls.map((t) => (
                  <option key={t.id} value={t.id}>
                    {t.name} · {CATEGORY_LABEL[t.category_current ?? t.category]}
                  </option>
                ))}
              </select>
              {tpl && tpl.category !== 'marketing' ? (
                <div className="hint" style={{ color: 'var(--warn)' }}>
                  Es una plantilla de servicio: Meta puede recategorizarla si se usa para promociones. Para campañas usa una de marketing.
                </div>
              ) : null}
            </div>
            {keys.map(({ key: k, label }) => (
              <div className="fld full" key={k}>
                <label>{label}</label>
                <div className="row" style={{ gap: 6 }}>
                  <select
                    className="sel"
                    style={{ width: 210 }}
                    value={bind[k]?.source ?? ''}
                    onChange={(e) => setBind({ ...bind, [k]: { source: e.target.value as VarBinding['source'], value: bind[k]?.value, fallback: bind[k]?.fallback ?? 'cliente' } })}
                  >
                    <option value="">Elige…</option>
                    <option value="contact.first_name">Nombre del cliente</option>
                    <option value="contact.name">Nombre completo</option>
                    <option value="fixed">Texto fijo</option>
                  </select>
                  {bind[k]?.source === 'fixed' ? (
                    <input className="inp" value={bind[k]?.value ?? ''} onChange={(e) => setBind({ ...bind, [k]: { ...bind[k], value: e.target.value } })} placeholder="Ej.: 20 %" />
                  ) : bind[k] ? (
                    <input
                      className="inp"
                      value={bind[k]?.fallback ?? ''}
                      onChange={(e) => setBind({ ...bind, [k]: { ...bind[k], fallback: e.target.value } })}
                      placeholder="Si no hay nombre"
                      title="Se usa cuando el cliente no tiene nombre"
                    />
                  ) : null}
                </div>
              </div>
            ))}
            {tpl && fixedSpecs.length ? (
              <div className="full">
                <VarsForm t={tpl} vars={fixed} onChange={setFixed} only={(v) => v.kind !== 'text'} />
              </div>
            ) : null}
          </div>
          {tpl ? (
            <WaPreview t={previewOf(tpl)} vars={sampleVars} />
          ) : (
            <div className="wa-prev empty">Elige una plantilla para ver cómo llega.</div>
          )}
        </div>
      ) : null}

      {step === 1 ? (
        <div className="tpl-grid">
          <div>
            <div className="seg" role="group" aria-label="Tipo de audiencia" style={{ marginBottom: 12 }}>
              <button aria-pressed={!useList} onClick={() => setUseList(false)}>
                Clientes de Kenex
              </button>
              <button aria-pressed={useList} onClick={() => setUseList(true)}>
                Lista de números
              </button>
            </div>
            {useList ? (
              <div className="fld">
                <label htmlFor="cw-ph">Números (uno por línea, con o sin {s.country === 'PA' ? '+507' : '+58'})</label>
                <textarea id="cw-ph" rows={10} value={phonesText} onChange={(e) => setPhonesText(e.target.value)} placeholder={s.country === 'PA' ? '+50761234567\n6123-4567' : '+584121234567\n04241234567'} />
                <div className="hint">
                  {fmt(phones.length)} números válidos. Al pegar una lista declaras que esas personas aceptaron recibir promociones de {account?.name ?? 'la marca'}. Se
                  respetan igual las bajas.
                </div>
              </div>
            ) : (
              <div className="aud-filters">
                <div className="fld">
                  <label>Última vez que escribieron</label>
                  <select className="sel" value={aud.last_contact_days ?? 0} onChange={(e) => setAud({ ...aud, last_contact_days: Number(e.target.value) || null })}>
                    {DAYS.map(([d, l]) => (
                      <option key={d} value={d}>
                        {l}
                      </option>
                    ))}
                  </select>
                </div>
                <div className="fld">
                  <label>Embudo</label>
                  <div className="scope-chips">
                    {Object.entries(VERTICAL_SHORT).map(([k, l]) => (
                      <button key={k} type="button" className={`chip ${aud.verticals?.includes(k) ? 'on' : ''}`} aria-pressed={!!aud.verticals?.includes(k)} onClick={() => toggleIn('verticals', k)}>
                        {l}
                      </button>
                    ))}
                  </div>
                </div>
                <div className="fld">
                  <label>Etapa</label>
                  <div className="scope-chips">
                    {visibleStages.map((st) => (
                      <button key={st.id} type="button" className={`chip ${aud.stages?.includes(st.key) ? 'on' : ''}`} aria-pressed={!!aud.stages?.includes(st.key)} onClick={() => toggleIn('stages', st.key)}>
                        {aud.verticals?.length === 1 ? st.name : `${VERTICAL_SHORT[st.pipeline.vertical as keyof typeof VERTICAL_SHORT] ?? ''} · ${st.name}`}
                      </button>
                    ))}
                  </div>
                </div>
                {(labels.data ?? []).length ? (
                  <div className="fld">
                    <label>Etiquetas</label>
                    <div className="scope-chips">
                      {(labels.data ?? []).map((l: LabelDef) => (
                        <button key={l.key} type="button" className={`chip ${aud.labels?.includes(l.key) ? 'on' : ''}`} aria-pressed={!!aud.labels?.includes(l.key)} onClick={() => toggleIn('labels', l.key)}>
                          {l.name}
                        </button>
                      ))}
                    </div>
                  </div>
                ) : null}
                <div className="fld">
                  <label>Pedidos</label>
                  <div className="seg" role="group" aria-label="Pedidos">
                    {[
                      [null, 'Todos'],
                      [true, 'Con pedido'],
                      [false, 'Sin pedido'],
                    ].map(([v, l]) => (
                      <button key={String(v)} aria-pressed={(aud.has_order ?? null) === v} onClick={() => setAud({ ...aud, has_order: v as boolean | null })}>
                        {l as string}
                      </button>
                    ))}
                  </div>
                </div>
                <label className="row" style={{ gap: 6, fontWeight: 500 }}>
                  <input type="checkbox" checked={aud.brand_only !== false} onChange={(e) => setAud({ ...aud, brand_only: e.target.checked })} />
                  Solo quienes escribieron a {account?.name ?? 'esta marca'}
                </label>
              </div>
            )}
          </div>
          <div className="card" style={{ padding: 14, alignSelf: 'start' }}>
            <b>Quiénes la reciben</b>
            {pvErr ? <p className="faint">{pvErr}</p> : pv ? <PreviewNumbers p={pv} /> : <p className="faint">Contando…</p>}
            <p className="hint" style={{ marginTop: 8 }}>
              Siempre se excluyen: bajas, sin consentimiento, números +1, sin WhatsApp, quien recibió otra campaña hace poco y quien está conversando con un
              asesor.
            </p>
          </div>
        </div>
      ) : null}

      {step === 2 ? (
        <div className="form-grid" style={{ maxWidth: 560 }}>
          <div className="fld full">
            <label>Cuándo</label>
            <div className="seg" role="group" aria-label="Cuándo">
              <button aria-pressed={mode === 'now'} onClick={() => setMode('now')}>
                Apenas se apruebe
              </button>
              <button aria-pressed={mode === 'scheduled'} onClick={() => setMode('scheduled')}>
                Programar
              </button>
            </div>
          </div>
          {mode === 'scheduled' ? (
            <div className="fld full">
              <label htmlFor="cw-w">Fecha y hora (Caracas)</label>
              <input id="cw-w" type="datetime-local" value={when} onChange={(e) => setWhen(e.target.value)} />
            </div>
          ) : null}
          <div className="fld full">
            <label htmlFor="cw-max">Tope de envíos (opcional)</label>
            <input id="cw-max" type="number" min={1} value={maxR} onChange={(e) => setMaxR(e.target.value.replace(/\D/g, ''))} placeholder="Sin tope" />
            <div className="hint">Útil para probar primero con un grupo pequeño.</div>
          </div>
          <p className="hint full">Fuera del horario permitido (Reglas de envío) la campaña espera y sigue al abrir el horario. Si falla más del 30 %, se pausa sola.</p>
        </div>
      ) : null}

      {step === 3 ? (
        <div className="tpl-grid">
          <dl className="kv" style={{ alignSelf: 'start' }}>
            <dt>Campaña</dt>
            <dd>{name}</dd>
            <dt>Número</dt>
            <dd>{account?.name}</dd>
            <dt>Plantilla</dt>
            <dd>
              <code>{tpl?.name}</code>
            </dd>
            <dt>Audiencia</dt>
            <dd>{useList ? `${fmt(phones.length)} números pegados` : audienceText(def, stages.data ?? [], labels.data ?? [])}</dd>
            <dt>Envío</dt>
            <dd>{mode === 'now' ? 'Apenas se apruebe' : dateTime(new Date(when).toISOString())}</dd>
            {maxR ? (
              <>
                <dt>Tope</dt>
                <dd>{fmt(Number(maxR))}</dd>
              </>
            ) : null}
            <dt>Aprobación</dt>
            <dd>Otra persona con permiso «Aprobar campañas»</dd>
          </dl>
          {tpl ? <WaPreview t={previewOf(tpl)} vars={sampleVars} /> : null}
        </div>
      ) : null}

      <div className="modal-f">
        {step > 0 ? (
          <button className="btn" style={{ marginRight: 'auto' }} onClick={() => setStep(step - 1)}>
            Atrás
          </button>
        ) : null}
        <button className="btn" disabled={busy || !stepOk[0]} onClick={() => save(false)}>
          Guardar borrador
        </button>
        {step < 3 ? (
          <button className="btn pri" disabled={!stepOk[step]} onClick={() => setStep(step + 1)}>
            Siguiente
          </button>
        ) : (
          <button className="btn pri" disabled={busy || !stepOk.every(Boolean)} onClick={() => save(true)}>
            <Icon name="send" size="sm" />
            Enviar a aprobación
          </button>
        )}
      </div>
    </Modal>
  );
}

function audienceText(d: AudienceDef, stages: StageWithPipeline[], labels: LabelDef[]): string {
  const parts: string[] = [];
  parts.push(d.last_contact_days ? `escribieron en los últimos ${d.last_contact_days} días` : 'cualquier fecha');
  if (d.verticals?.length) parts.push(d.verticals.map((v) => VERTICAL_SHORT[v as keyof typeof VERTICAL_SHORT] ?? v).join(' o '));
  if (d.stages?.length) parts.push(`etapa ${d.stages.map((k) => stages.find((s) => s.key === k)?.name ?? k).join(' o ')}`);
  if (d.labels?.length) parts.push(`etiqueta ${d.labels.map((k) => labels.find((l) => l.key === k)?.name ?? k).join(' o ')}`);
  if (d.has_order != null) parts.push(d.has_order ? 'con pedido' : 'sin pedido');
  return parts.join(' · ');
}
function toLocalInput(iso: string): string {
  const d = new Date(iso);
  const p = (n: number) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}T${p(d.getHours())}:${p(d.getMinutes())}`;
}

// ─────────────────────────── reglas ───────────────────────────
function SettingsCard() {
  const s = useSession();
  const toast = useToast();
  const cfg = useAsync(() => fetchCampaignSettings(s.country), [s.country], null);
  const [f, setF] = useState<CampaignSettings | null>(null);
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    // eslint-disable-next-line react-hooks/set-state-in-effect -- load the stored values into the inputs
    if (cfg.data) setF(cfg.data);
  }, [cfg.data]);
  const editable = s.can('campanas', 'approve');
  if (cfg.error) return <ErrorState error={cfg.error} onRetry={cfg.reload} />;
  if (!f) return <SkeletonRows n={3} />;
  const save = async () => {
    setBusy(true);
    try {
      await saveCampaignSettings(f);
      toast('Reglas guardadas');
      cfg.reload();
    } catch (e) {
      toast(errMsg(e), 'err');
    } finally {
      setBusy(false);
    }
  };
  return (
    <section className="card" style={{ padding: 16, maxWidth: 720 }}>
      <div className="form-grid">
        <div className="fld full">
          <label htmlFor="cs-c">Quién puede recibir promociones</label>
          <select id="cs-c" className="sel" value={f.consent_rule} disabled={!editable} onChange={(e) => setF({ ...f, consent_rule: e.target.value as CampaignSettings['consent_rule'] })}>
            <option value="inbound">Quien nos escribió por WhatsApp a esa marca, salvo que se haya dado de baja</option>
            <option value="explicit">Solo quien aceptó expresamente (formulario, lista importada)</option>
          </select>
          <div className="hint">Meta exige permiso del cliente para marketing. Toda campaña de marketing debe llevar el botón «No quiero promociones».</div>
        </div>
        <div className="fld">
          <label htmlFor="cs-f">Sin envíos desde</label>
          <input id="cs-f" type="time" value={f.quiet_from.slice(0, 5)} disabled={!editable} onChange={(e) => setF({ ...f, quiet_from: e.target.value })} />
        </div>
        <div className="fld">
          <label htmlFor="cs-t">hasta</label>
          <input id="cs-t" type="time" value={f.quiet_to.slice(0, 5)} disabled={!editable} onChange={(e) => setF({ ...f, quiet_to: e.target.value })} />
        </div>
        <div className="fld">
          <label htmlFor="cs-d">Máximo una campaña cada (días)</label>
          <input id="cs-d" type="number" min={1} max={90} value={f.frequency_days} disabled={!editable} onChange={(e) => setF({ ...f, frequency_days: Math.max(1, Math.min(90, Number(e.target.value) || 7)) })} />
        </div>
        <div className="fld">
          <label htmlFor="cs-p">Costo por mensaje de marketing (USD)</label>
          <input
            id="cs-p"
            type="number"
            step="0.001"
            min={0}
            value={f.marketing_cost_usd ?? ''}
            disabled={!editable}
            onChange={(e) => setF({ ...f, marketing_cost_usd: e.target.value === '' ? null : Number(e.target.value) })}
          />
          <div className="hint">Para estimar; Meta factura el costo real por mensaje entregado.</div>
        </div>
      </div>
      {editable ? (
        <div className="modal-f">
          <button className="btn pri" onClick={save} disabled={busy}>
            Guardar
          </button>
        </div>
      ) : (
        <p className="hint">Solo quien aprueba campañas cambia estas reglas.</p>
      )}
    </section>
  );
}

/** Shipping notice with the MRW guide (0492): switch, last 24 h / 7 days and the latest notices. */
// «Automáticos» (0564): todo lo que sale solo por WhatsApp, con su estado y cuánto envía. Gabriel, 11-dic: «poner todas para
// saber cuáles están activas y cuántas se envían».
const AUTO_INFO: Record<AutoSendKey, { name: string; when: string; template: boolean; href?: string }> = {
  order_received: { name: 'Pedido recibido', when: 'Cada pedido nuevo de Cashea o de la tienda web, si el cliente no tiene conversación reciente en esa marca. Espera hasta 6 h a que Odoo traiga el teléfono.', template: true },
  shipped_mrw: { name: 'Aviso de envío con la guía MRW', when: 'Cuando el pedido pasa a «enviado» en Odoo con la foto de la guía MRW (detalle abajo).', template: true },
  followups: { name: 'Seguimientos', when: 'Los programa el asesor desde la conversación; salen solos si el cliente no responde.', template: true },
  csat: { name: 'Encuesta de satisfacción', when: 'Tras cerrar una conversación que atendió una persona, si sigue abierta la ventana de 24 h.', template: false, href: '/encuestas' },
  assignment_notice: { name: 'Aviso «Tu caso ya lo tiene…»', when: 'Cuando Nova pasa la conversación a un asesor y queda asignada (uno por traspaso).', template: false },
  ooh_notice: { name: 'Aviso fuera de horario', when: 'Cuando el cliente necesita una persona fuera del horario de atención (uno por periodo).', template: false },
  dispatch_label: { name: 'Foto de la guía', when: 'Nova la manda cuando el cliente pregunta por su envío y la guía ya tiene foto.', template: false },
};
const AUTO_STATE: Record<AutoSend['state'], { label: string; tone: string }> = {
  on: { label: 'Encendido', tone: 'ok' },
  off: { label: 'Apagado', tone: 'line' },
  always: { label: 'Siempre activo', tone: 'ok' },
  advisor: { label: 'Lo programa el asesor', tone: 'info' },
  on_request: { label: 'Cuando el cliente pregunta', tone: 'info' },
};

function AutoSendsCard() {
  const s = useSession();
  const ov = useAsync(() => fetchAutoSends(s.country), [s.country], null);
  if (ov.error) return <ErrorState error={ov.error} onRetry={ov.reload} />;
  if (!ov.data) return <SkeletonRows n={5} />;
  const rows = ov.data;
  const cost7 = rows.reduce((a, r) => a + (r.d7.cost_usd ?? 0), 0);
  const sent1 = rows.reduce((a, r) => a + (r.d1.sent ?? 0), 0);
  const sent7 = rows.reduce((a, r) => a + (r.d7.sent ?? 0), 0);
  const active = rows.filter((r) => r.state !== 'off').length;
  const pct = (a?: number, b?: number) => (a != null && b ? `${Math.round((a / b) * 100)} %` : '—');
  return (
    <section className="card" style={{ padding: 16, marginBottom: 12 }}>
      <h3 style={{ margin: 0 }}>Envíos automáticos por WhatsApp</h3>
      <p className="hint" style={{ marginTop: 4, maxWidth: 760 }}>
        Lo que sale sin que nadie lo escriba. Las plantillas las cobra Meta y pueden salir fuera de la ventana de 24 h; los mensajes dentro de la conversación no tienen costo.
        Las respuestas de Nova no están aquí: son la atención misma.
      </p>
      <div className="kpis camp-kpis" style={{ marginTop: 10 }}>
        <Kpi k="Activos" v={`${active} de ${rows.length}`} d={rows.filter((r) => r.state === 'off').map((r) => AUTO_INFO[r.key]?.name).join(', ') || 'ninguno apagado'} />
        <Kpi k="Enviados 24 h" v={fmt(sent1)} d="todos los automáticos" />
        <Kpi k="Enviados 7 días" v={fmt(sent7)} d="todos los automáticos" />
        <Kpi k="Costo 7 días" v={usd(cost7)} d="plantillas de pedido (Meta)" />
      </div>
      <div className="tbl-wrap auto-t" style={{ marginTop: 14 }}>
        <table className="t">
          <thead>
            <tr>
              <th>Envío</th>
              <th>Estado</th>
              <th style={{ textAlign: 'right' }}>24 h</th>
              <th style={{ textAlign: 'right' }}>7 días</th>
              <th style={{ textAlign: 'right' }}>Leídos</th>
              <th style={{ textAlign: 'right' }}>Respondieron</th>
              <th style={{ textAlign: 'right' }}>No salieron</th>
              <th style={{ textAlign: 'right' }}>Costo 7 días</th>
            </tr>
          </thead>
          <tbody>
            {rows.map((r) => {
              const info = AUTO_INFO[r.key] ?? { name: r.key, when: '', template: false };
              const st = AUTO_STATE[r.state] ?? { label: r.state, tone: 'line' };
              const notOut = (r.d7.skipped ?? 0) + (r.d7.failed ?? 0);
              const reasons = Object.entries(r.skip_reasons ?? {})
                .sort((a, b) => b[1] - a[1])
                .map(([k, n]) => `${AUTO_SKIP[k] ?? k}: ${fmt(n)}`)
                .join(' · ');
              return (
                <tr key={r.key}>
                  <td style={{ whiteSpace: 'normal', minWidth: 300, maxWidth: 420, verticalAlign: 'top' }}>
                    <b>{info.name}</b> <span className="pill line">{info.template ? 'Plantilla' : 'En la conversación'}</span>
                    <div className="hint">{info.when}</div>
                    {info.href ? (
                      <Link className="hint" href={info.href}>
                        Configurar
                      </Link>
                    ) : null}
                  </td>
                  <td style={{ whiteSpace: 'normal', minWidth: 150, verticalAlign: 'top' }}>
                    <span className={`pill ${st.tone}`}>{st.label}</span>
                    {r.state === 'on' && r.since ? <div className="hint">desde {dateTime(r.since)}</div> : null}
                    {r.d1.pending ? <div className="hint">{fmt(r.d1.pending)} en espera</div> : null}
                  </td>
                  <td style={{ textAlign: 'right', verticalAlign: 'top' }}>{fmt(r.d1.sent ?? 0)}</td>
                  <td style={{ textAlign: 'right', verticalAlign: 'top' }}>{fmt(r.d7.sent ?? 0)}</td>
                  <td style={{ textAlign: 'right', verticalAlign: 'top' }}>{r.d7.read != null ? pct(r.d7.read, r.d7.sent) : '—'}</td>
                  <td style={{ textAlign: 'right', verticalAlign: 'top' }}>
                    {r.d7.replied != null ? (
                      <>
                        {fmt(r.d7.replied)}
                        <div className="hint">{pct(r.d7.replied, r.d7.sent)}</div>
                      </>
                    ) : (
                      '—'
                    )}
                  </td>
                  <td style={{ textAlign: 'right', whiteSpace: 'normal', minWidth: 190, verticalAlign: 'top' }} title={reasons || undefined}>
                    {notOut ? fmt(notOut) : '—'}
                    {Object.entries(r.skip_reasons ?? {})
                      .sort((a, b) => b[1] - a[1])
                      .slice(0, 3)
                      .map(([k, n]) => (
                        <div key={k} className="hint">
                          {AUTO_SKIP[k] ?? k}: {fmt(n)}
                        </div>
                      ))}
                  </td>
                  <td style={{ textAlign: 'right', verticalAlign: 'top' }}>{info.template && r.d7.cost_usd != null ? usd(r.d7.cost_usd) : info.template ? '—' : 'sin costo'}</td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>
    </section>
  );
}

function NoticesCard() {
  const s = useSession();
  const toast = useToast();
  const ov = useAsync(() => fetchOrderNotify(s.country), [s.country], null);
  const [busy, setBusy] = useState(false);
  const [confirm, setConfirm] = useState(false);
  const editable = s.can('campanas', 'approve');
  if (ov.error) return <ErrorState error={ov.error} onRetry={ov.reload} />;
  if (!ov.data) return <SkeletonRows n={3} />;
  const { settings: cfg, day, week, recent } = ov.data;
  const on = !!cfg?.enabled;
  const toggle = async () => {
    if (!on && !confirm) return setConfirm(true);
    setBusy(true);
    try {
      await setOrderNotify(s.country, !on);
      toast(on ? 'Avisos apagados' : 'Avisos encendidos: salen con los pedidos que se envíen desde ahora');
      setConfirm(false);
      ov.reload();
    } catch (e) {
      toast(errMsg(e), 'err');
    } finally {
      setBusy(false);
    }
  };
  return (
    <section className="card" style={{ padding: 16 }}>
      <div className="row" style={{ justifyContent: 'space-between', gap: 12, flexWrap: 'wrap' }}>
        <div style={{ maxWidth: 620 }}>
          <h3 style={{ margin: 0 }}>Aviso de envío por MRW</h3>
          <p className="hint" style={{ marginTop: 4 }}>
            Cuando un pedido de {(cfg?.agencies ?? []).join(' o ')} pasa a «enviado» con la foto de la guía en Odoo, se manda la plantilla de envío de su marca con el número de orden y el número de guía MRW leído de la foto (si no coincide con el de Odoo, no sale). La conversación queda en Información, cerrada; si el cliente responde, se reabre. Un aviso por pedido; servicio ≈ {usd(0.0113)} cada uno.
          </p>
        </div>
        <div className="row" style={{ gap: 8 }}>
          <span className={`pill ${on ? 'ok' : 'line'}`}>{on ? `Encendido desde ${dateTime(cfg?.start_at ?? null)}` : 'Apagado'}</span>
          {editable ? (
            <button className={`btn ${on ? '' : 'pri'}`} onClick={toggle} disabled={busy}>
              {on ? 'Apagar' : confirm ? 'Confirmar: encender' : 'Encender'}
            </button>
          ) : null}
        </div>
      </div>
      <div className="kpis camp-kpis" style={{ marginTop: 14 }}>
        <Kpi k="Enviados" v={fmt(day.sent)} d="últimas 24 h" />
        <Kpi k="Leídos" v={fmt(day.read)} d={day.sent ? `${Math.round((day.read / day.sent) * 100)} % de los enviados` : '24 h'} />
        <Kpi k="Respondieron" v={fmt(day.replied)} d="24 h (conversación reabierta)" />
        <Kpi k="Esperando guía" v={fmt(day.waiting)} d={day.failed ? `${day.failed} fallaron` : 'sin fallos'} />
        <Kpi k="Enviados 7 días" v={fmt(week.sent)} d={`${fmt(week.replied)} respondieron`} />
        <Kpi k="Costo 7 días" v={usd(week.cost_usd)} d="tarifa de servicio de Meta" />
      </div>
      {recent.length ? (
        <div className="tbl-wrap" style={{ marginTop: 14 }}>
        <table className="t">
          <thead>
            <tr>
              <th>Cuándo</th>
              <th>Aviso</th>
              <th>Pedido</th>
              <th>Orden</th>
              <th>Guía MRW</th>
              <th>Estado</th>
            </tr>
          </thead>
          <tbody>
            {recent.map((r) => (
              <tr key={r.order_key}>
                <td>{dateTime(r.t)}</td>
                <td>{r.kind === 'order_received' ? 'Pedido recibido' : 'Envío MRW'}</td>
                <td>
                  {r.brand ? <BrandTag brand={r.brand} /> : null} {r.odoo_name}
                </td>
                <td>{r.order_number}</td>
                <td className="mono">{r.guide || '—'}</td>
                <td>
                  <span className={`pill ${NOTICE_STATUS[r.status]?.tone ?? 'line'}`}>{NOTICE_STATUS[r.status]?.label ?? r.status}</span>
                  {r.replied_at ? <span className="pill ok" style={{ marginLeft: 4 }}>Respondió</span> : null}
                  {r.skip_reason || r.error ? <div className="hint">{r.error ?? AUTO_SKIP[r.skip_reason ?? ''] ?? NOTICE_SKIP[r.skip_reason ?? ''] ?? r.skip_reason}</div> : null}
                  {r.conversation_id ? (
                    <Link className="hint" href={`/inbox?c=${r.conversation_id}`}>
                      Ver conversación
                    </Link>
                  ) : null}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
        </div>
      ) : (
        <p className="hint" style={{ marginTop: 14 }}>
          Aún no ha salido ningún aviso de pedido.
        </p>
      )}
    </section>
  );
}
