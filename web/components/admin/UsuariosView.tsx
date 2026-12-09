'use client';
import { useMemo, useState, type FormEvent } from 'react';
import { Icon } from '../Icon';
import { Avatar, Empty, ErrorState, Modal, Ratio, SkeletonRows, Toggle, useToast } from '../ui';
import { effectiveRole, useSession } from '@/lib/session';
import { useAsync, useNow } from '@/lib/hooks';
import { capOf, fetchQueues, fetchTeam, queueNamesOf, ROLE_ORDER, setQueueMember, updateMembership, type TeamMember } from '@/lib/data/admin';
import { dateTime, errMsg, fmt } from '@/lib/format';
import { ROLE_LABEL, ROLE_PILL, brandLabel } from '@/lib/labels';
import { supabase } from '@/lib/supabase/client';
import { VERTICALS, type Membership, type Queue, type Role } from '@/lib/types';
import { VERTICAL_LABEL } from '@/lib/labels';
import { fetchRoles, type LabelDef, type RoleRow } from '@/lib/data/roles';
import { LabelChip, useLabelDefs } from '../LabelChip';
import { PRESENCE_LABEL, PRESENCE_PILL, presenceOf } from './EquipoView';

// ---------- Alcance (0477): marcas, embudos y etiquetas que atiende la persona; vacío = todos ----------
export interface Scope {
  brands: string[];
  verticals: string[];
  labels: string[];
}
const BRANDS = [
  ['cubitt', 'Cubitt'],
  ['casio', 'Casio'],
] as const;
function scopeOf(m: Membership): Scope {
  return { brands: m.brands ?? [], verticals: m.verticals ?? [], labels: m.labels ?? [] };
}
/** What of the queue falls outside the scope, or null when covered: same rule as kenex_meta.member_covers_queue (0527),
 *  which keeps the round robin from handing that queue's conversations to the person. */
function queueScopeGap(sc: Scope, q: Queue): string | null {
  if (q.brand && sc.brands.length && !sc.brands.includes(q.brand)) return `la marca ${brandLabel(q.brand)}`;
  if (q.vertical && sc.verticals.length && !sc.verticals.includes(q.vertical)) return `el embudo ${VERTICAL_LABEL[q.vertical]}`;
  return null;
}
function ChipSet({ label, all, items, value, onChange, disabled }: { label: string; all: string; items: { key: string; node: React.ReactNode }[]; value: string[]; onChange: (v: string[]) => void; disabled?: boolean }) {
  return (
    <div className="fld" style={{ marginBottom: 10 }}>
      <span style={{ fontSize: 12.5, fontWeight: 600 }}>{label}</span>
      <div className="scope-chips" role="group" aria-label={label}>
        <button type="button" aria-pressed={!value.length} disabled={disabled} onClick={() => onChange([])}>
          {all}
        </button>
        {items.map((it) => (
          <button
            type="button"
            key={it.key}
            aria-pressed={value.includes(it.key)}
            disabled={disabled}
            onClick={() => onChange(value.includes(it.key) ? value.filter((x) => x !== it.key) : [...value, it.key])}
          >
            {it.node}
          </button>
        ))}
      </div>
    </div>
  );
}
export function ScopeEditor({ scope, onChange, disabled, labelDefs, isAdminRole }: { scope: Scope; onChange: (s: Scope) => void; disabled?: boolean; labelDefs: LabelDef[]; isAdminRole?: boolean }) {
  if (isAdminRole) return <p className="faint" style={{ fontSize: 12.5 }}>El rol Administrador ve todas las marcas, embudos y etiquetas.</p>;
  return (
    <>
      <ChipSet label="Marcas" all="Ambas marcas" items={BRANDS.map(([k, n]) => ({ key: k, node: n }))} value={scope.brands} onChange={(v) => onChange({ ...scope, brands: v.length === BRANDS.length ? [] : v })} disabled={disabled} />
      <ChipSet label="Embudos" all="Todos los embudos" items={VERTICALS.map((v) => ({ key: v, node: VERTICAL_LABEL[v] }))} value={scope.verticals} onChange={(v) => onChange({ ...scope, verticals: v.length === VERTICALS.length ? [] : v })} disabled={disabled} />
      {labelDefs.filter((d) => d.active).length ? (
        <ChipSet
          label="Canal de venta y etiquetas"
          all="Todas"
          items={labelDefs.filter((d) => d.active).map((d) => ({ key: d.key, node: <LabelChip def={d} /> }))}
          value={scope.labels}
          onChange={(v) => onChange({ ...scope, labels: v })}
          disabled={disabled}
        />
      ) : null}
      <p className="faint" style={{ fontSize: 12, margin: '-2px 0 10px' }}>
        Ve y recibe solo las conversaciones de esas marcas, embudos y etiquetas (más las que tenga asignadas). Con canal de venta (Shopify, Odoo, Cashea) o etiquetas, el reparto solo le asigna las que llevan alguna de ellas o las que aún no tienen pedido ligado.
      </p>
    </>
  );
}
function ScopeSummary({ m, byKey }: { m: Membership; byKey: Map<string, LabelDef> }) {
  const parts: React.ReactNode[] = [];
  if (m.brands?.length) parts.push(<span key="b" className="pill line">{m.brands.map(brandLabel).join(' + ')}</span>);
  if (m.verticals?.length) parts.push(<span key="v" className="pill line">{m.verticals.map((v) => VERTICAL_LABEL[v as keyof typeof VERTICAL_LABEL] ?? v).join(' + ')}</span>);
  for (const l of m.labels ?? []) parts.push(<LabelChip key={`l${l}`} def={byKey.get(l)} name={l} />);
  return parts.length ? <span className="clbls">{parts}</span> : <span className="faint">Todo</span>;
}

// ---------- Edge Function admin-users (service role on the server; never in the browser) ----------
interface Invitation {
  id: string;
  email: string;
  full_name: string | null;
  user_id: string | null;
  country: string | null;
  role: Role;
  queues: string[];
  max_concurrent: number;
  link_type: 'invite' | 'recovery';
  status: 'sent' | 'email_pending' | 'failed' | 'accepted' | 'revoked';
  sent_at: string | null;
  link_issued_at: string | null;
  error: string | null;
  attempts: number;
  created_at: string;
  invited_by_name: string | null;
  link_expired: boolean;
}
interface InviteResult {
  email_status: 'sent' | 'email_pending' | 'failed' | 'none';
  created_with_password?: boolean;
  email_message: string | null;
  invite_url?: string;
  reset_url?: string;
  link_ttl?: string;
}

async function adminUsers<T>(body: Record<string, unknown>): Promise<T> {
  const { data, error } = await supabase().functions.invoke('admin-users', { body: { app_url: window.location.origin, ...body } });
  if (error) {
    // FunctionsHttpError: the Spanish message is in the JSON body ({error}).
    const ctx = (error as { context?: unknown }).context;
    if (ctx instanceof Response) {
      const j = (await ctx.json().catch(() => null)) as { error?: string } | null;
      if (j?.error) throw new Error(j.error);
    }
    throw error;
  }
  return data as T;
}

const INV_STATUS: Record<Invitation['status'], { label: string; pill: string }> = {
  sent: { label: 'Enviada', pill: 'ok' },
  email_pending: { label: 'Correo pendiente: remitente sin verificar', pill: 'warn' },
  failed: { label: 'Falló el envío', pill: 'bad' },
  accepted: { label: 'Aceptada', pill: 'ok' },
  revoked: { label: 'Cancelada', pill: 'line' },
};
function invStatus(i: Invitation): { label: string; pill: string } {
  if (i.status === 'email_pending' && /dry_run/.test(i.error ?? '')) return { label: 'Sin enviar (prueba)', pill: 'line' };
  if (i.status === 'email_pending' && i.error && !/remitente|dominio/i.test(i.error)) return { label: 'Correo pendiente', pill: 'warn' };
  return INV_STATUS[i.status];
}

async function copyText(text: string): Promise<boolean> {
  try {
    await navigator.clipboard.writeText(text);
    return true;
  } catch {
    return false;
  }
}

/** No access in this country: account deactivated or every membership turned off. */
function isOff(m: TeamMember): boolean {
  return !m.profile.active || !m.memberships.some((x) => x.active);
}

export function UsuariosView() {
  const s = useSession();
  const toast = useToast();
  const now = useNow(60000);
  const team = useAsync(() => fetchTeam(s.country, true), [s.country], []);
  const queues = useAsync(() => fetchQueues(s.country), [s.country], []);
  const roles = useAsync(fetchRoles, [], [], s.can('usuarios'));
  const roleById = useMemo(() => new Map((roles.data ?? []).map((r) => [r.id, r])), [roles.data]);
  const { byKey } = useLabelDefs();
  const canEditUsers = s.can('usuarios', 'edit');
  const canInvite = s.can('usuarios', 'create');
  const invitations = useAsync(
    () => adminUsers<{ invitations: Invitation[]; link_ttl: string }>({ action: 'list_invitations', country: s.country }),
    [s.country],
    { invitations: [], link_ttl: '1 hora' },
    canInvite,
  );
  const [q, setQ] = useState('');
  const [showOff, setShowOff] = useState(false);
  const [edit, setEdit] = useState<TeamMember | null>(null);
  const [inviting, setInviting] = useState(false);
  const [share, setShare] = useState<{ email: string; url: string; ttl: string; reason: string | null } | null>(null);
  const [busyInv, setBusyInv] = useState<string | null>(null);

  const invAction = async (inv: Invitation, action: 'resend_invite' | 'invite_link' | 'revoke_invite') => {
    if (action === 'revoke_invite' && !window.confirm(`¿Cancelar la invitación de ${inv.email}? El enlace deja de servir y se quita el acceso que daba.`)) return;
    setBusyInv(inv.id);
    try {
      const r = await adminUsers<InviteResult & { status?: string }>({ action, invitation_id: inv.id });
      if (action === 'revoke_invite') toast('Invitación cancelada');
      else if (action === 'resend_invite' && r.email_status === 'sent') toast(`Invitación reenviada a ${inv.email}`);
      else if (r.invite_url) {
        const copied = action === 'invite_link' ? await copyText(r.invite_url) : false;
        setShare({ email: inv.email, url: r.invite_url, ttl: r.link_ttl ?? '1 hora', reason: action === 'resend_invite' ? r.email_message : copied ? 'Enlace nuevo copiado al portapapeles.' : null });
      }
      invitations.reload();
    } catch (e) {
      toast(errMsg(e), 'err');
    } finally {
      setBusyInv(null);
    }
  };
  const pendingInv = invitations.data?.invitations ?? [];
  // Deactivated accounts and people whose access was turned off (e.g. a cancelled invitation) live under «Desactivados»,
  // so they can be reactivated, have a mistyped email fixed or, if never used, be deleted (Gabriel, 6-dic-2026).
  const offCount = useMemo(() => (team.data ?? []).filter(isOff).length, [team.data]);
  const list = useMemo(() => {
    const t = q.trim().toLowerCase();
    return (team.data ?? []).filter((m) => isOff(m) === showOff && (!t || `${m.profile.full_name ?? ''} ${m.profile.email ?? ''}`.toLowerCase().includes(t)));
  }, [team.data, q, showOff]);

  return (
    <div className="page">
      <div className="ph-title">
        <div>
          <h2>Usuarios</h2>
          <p>Rol, alcance (marcas, embudos y etiquetas), tope de conversaciones simultáneas y colas de cada persona. Los permisos de cada rol se editan en Roles y permisos.</p>
        </div>
        <button className="btn pri" onClick={() => setInviting(true)} disabled={!canInvite} title={canInvite ? undefined : 'Tu rol no puede crear usuarios'}>
          <Icon name="plus" size="sm" />
          Invitar usuario
        </button>
      </div>
      {canInvite && (pendingInv.length || invitations.error) ? (
        <section className="card" style={{ marginBottom: 14 }}>
          <div className="card-h">
            <h3 style={{ margin: 0, fontSize: 14 }}>Invitaciones pendientes</h3>
            <span className="faint" style={{ marginLeft: 'auto', fontSize: 12 }}>
              Cada enlace sirve una vez y vence en {invitations.data?.link_ttl ?? '1 hora'}; reenviar o copiar genera uno nuevo
            </span>
          </div>
          {invitations.error ? <ErrorState error={`No se pudieron cargar las invitaciones: ${invitations.error}`} onRetry={invitations.reload} compact /> : null}
          {pendingInv.length ? (
            <div className="tbl-wrap">
              <table className="t mcards">
                <thead>
                  <tr>
                    <th>Persona</th>
                    <th>Rol</th>
                    <th>Estado</th>
                    <th>Invitó</th>
                    <th aria-label="Acciones" />
                  </tr>
                </thead>
                <tbody>
                  {pendingInv.map((i) => {
                    const st = invStatus(i);
                    const busy = busyInv === i.id;
                    return (
                      <tr key={i.id}>
                        <td>
                          <b style={{ fontSize: 13 }}>{i.full_name ?? '—'}</b>
                          <div className="faint" style={{ fontSize: 12 }}>
                            {i.email}
                          </div>
                        </td>
                        <td data-label="Rol">
                          <span className={`pill ${ROLE_PILL[i.role]}`}>{ROLE_LABEL[i.role]}</span>
                          <span className="faint" style={{ fontSize: 12, marginLeft: 6 }}>
                            {i.country ?? 'Todos'}
                          </span>
                        </td>
                        <td data-label="Estado">
                          <span className={`pill ${st.pill}`} title={i.error ?? undefined}>
                            {st.label}
                          </span>
                          {i.link_expired ? (
                            <span className="pill line" style={{ marginLeft: 4 }}>
                              Enlace vencido
                            </span>
                          ) : null}
                          <div className="faint" style={{ fontSize: 11.5, marginTop: 3 }}>
                            {i.sent_at ? `Enviada ${dateTime(i.sent_at)}` : `Creada ${dateTime(i.created_at)}`}
                            {i.attempts > 1 ? ` · ${fmt(i.attempts)} enlaces` : ''}
                          </div>
                        </td>
                        <td data-label="Invitó" style={{ fontSize: 12.5 }}>{i.invited_by_name ?? '—'}</td>
                        <td data-m="acts" style={{ textAlign: 'right', whiteSpace: 'nowrap' }}>
                          <button className="btn xs" onClick={() => invAction(i, 'resend_invite')} disabled={busy}>
                            <Icon name="send" size="xs" />
                            Reenviar
                          </button>{' '}
                          <button className="btn xs" onClick={() => invAction(i, 'invite_link')} disabled={busy} title="Genera un enlace nuevo (el anterior deja de servir) y lo copia">
                            <Icon name="copy" size="xs" />
                            Copiar enlace de invitación
                          </button>{' '}
                          <button className="btn xs ghost" onClick={() => invAction(i, 'revoke_invite')} disabled={busy} aria-label={`Cancelar invitación de ${i.email}`}>
                            <Icon name="x" size="xs" />
                          </button>
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          ) : null}
        </section>
      ) : null}
      <section className="card">
        <div className="card-h">
          <input className="inp" style={{ maxWidth: 320 }} placeholder="Buscar por nombre o correo…" value={q} onChange={(e) => setQ(e.target.value)} aria-label="Buscar usuarios" />
          {offCount || showOff ? (
            <button className={showOff ? 'btn sm pri' : 'btn sm'} onClick={() => setShowOff((v) => !v)} aria-pressed={showOff} title="Cuentas desactivadas o sin acceso en este país">
              <Icon name={showOff ? 'users' : 'slash'} size="xs" />
              {showOff ? 'Ver activos' : `Desactivados (${fmt(offCount)})`}
            </button>
          ) : null}
          <span className="faint" style={{ marginLeft: 'auto', fontSize: 12 }}>
            {fmt(list.length)} {showOff ? 'desactivadas' : 'personas'}
          </span>
        </div>
        {team.error ? <ErrorState error={`No se pudieron cargar los usuarios: ${team.error}`} onRetry={team.reload} /> : null}
        {team.loading && !team.data ? <SkeletonRows n={4} h={52} /> : null}
        {!team.loading && !team.error && !list.length ? <Empty icon="users" title={q ? 'Nadie coincide con la búsqueda' : showOff ? 'No hay cuentas desactivadas' : 'Sin usuarios en este país'} /> : null}
        {list.length ? (
          <div className="tbl-wrap">
            <table className="t mcards">
              <thead>
                <tr>
                  <th>Persona</th>
                  <th>Rol</th>
                  <th>Alcance</th>
                  <th>País</th>
                  <th style={{ textAlign: 'right' }} title="Conversaciones abiertas asignadas ahora / tope de conversaciones simultáneas">
                    Carga / tope
                  </th>
                  <th title="Cuántas colas de reparto tiene la persona (no son conversaciones en espera)">En colas</th>
                  <th>Estado</th>
                  <th aria-label="Acciones" />
                </tr>
              </thead>
              <tbody>
                {list.map((m) => {
                  const ms = m.memberships.slice().sort((a, b) => ROLE_ORDER.indexOf(a.role) - ROLE_ORDER.indexOf(b.role));
                  const st = presenceOf(m, now);
                  const qNames = queueNamesOf(m, queues.data ?? []);
                  return (
                    <tr key={m.profile.id}>
                      <td>
                        <div className="row" style={{ gap: 8 }}>
                          <Avatar name={m.profile.full_name ?? m.profile.email} size="sm" />
                          <div>
                            <b style={{ fontSize: 13 }}>{m.profile.full_name ?? '—'}</b>
                            <div className="faint" style={{ fontSize: 12 }}>
                              {m.profile.email}
                            </div>
                          </div>
                        </div>
                      </td>
                      <td data-label="Rol">
                        {ms.map((x) => (
                          <span key={x.id} className={`pill ${ROLE_PILL[x.role]}`} style={{ marginRight: 4 }}>
                            {(x.role_id && roleById.get(x.role_id)?.name) || ROLE_LABEL[x.role]}
                          </span>
                        ))}
                        {m.profile.is_platform_admin ? <span className="pill line">Plataforma</span> : null}
                      </td>
                      <td data-label="Alcance" style={{ fontSize: 12.5 }}>
                        {ms[0] ? <ScopeSummary m={ms[0]} byKey={byKey} /> : null}
                      </td>
                      <td data-label="País" style={{ fontSize: 12.5 }}>{ms.map((x) => x.country ?? 'Todos').join(', ')}</td>
                      <td data-label="Carga / tope" style={{ textAlign: 'right' }}>
                        <Ratio n={m.load} of={capOf(m)} />
                      </td>
                      <td data-label="En colas" style={{ fontSize: 12.5 }} title={qNames.join('\n')}>
                        {fmt(qNames.length)}
                      </td>
                      <td data-label="Estado">
                        {!m.profile.active ? <span className="pill bad">Desactivada</span> : isOff(m) ? <span className="pill bad" title="La cuenta existe pero no tiene acceso activo en este país">Sin acceso</span> : <span className={`pill ${PRESENCE_PILL[st]}`}>{PRESENCE_LABEL[st]}</span>}
                      </td>
                      <td data-m="acts" style={{ textAlign: 'right' }}>
                        <button className="btn xs" onClick={() => setEdit(m)} disabled={!canEditUsers}>
                          <Icon name="edit" size="xs" />
                          Editar
                        </button>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        ) : null}
      </section>
      {edit ? (
        <EditUser
          member={edit}
          queues={queues.data ?? []}
          roles={roles.data ?? []}
          onClose={() => setEdit(null)}
          onSaved={() => {
            team.reload();
            toast('Cambios guardados');
          }}
          onShareLink={setShare}
        />
      ) : null}
      {inviting ? (
        <InviteUser
          roles={roles.data ?? []}
          onClose={() => setInviting(false)}
          onDone={(r, email) => {
            setInviting(false);
            team.reload();
            invitations.reload();
            if (r.created_with_password) toast(`Usuario creado: ${email} ya puede entrar con la contraseña que le pusiste`);
            else if (r.email_status === 'sent') toast(`Invitación enviada a ${email}`);
            else if (r.invite_url) setShare({ email, url: r.invite_url, ttl: r.link_ttl ?? '1 hora', reason: r.email_message });
          }}
        />
      ) : null}
      {share ? <ShareLink {...share} onClose={() => setShare(null)} /> : null}
    </div>
  );
}

type ShareState = { email: string; url: string; ttl: string; reason: string | null };

function ShareLink({ email, url, ttl, reason, onClose }: ShareState & { onClose: () => void }) {
  const [copied, setCopied] = useState(false);
  return (
    <Modal title="Enlace de invitación" onClose={onClose} width={560}>
      <div className="st-error compact" role="status" style={{ background: 'var(--warn-bg)', color: 'var(--warn)', marginBottom: 12 }}>
        <Icon name="alert" size="sm" />
        <span style={{ flex: 1, minWidth: 0 }}>
          <b>Correo pendiente: remitente sin verificar.</b> {reason && !/copiado/i.test(reason) ? reason : 'El correo no salió.'} Comparte este enlace con <b>{email}</b> por otro medio (WhatsApp, chat interno).
        </span>
      </div>
      {reason && /copiado/i.test(reason) ? <p className="faint" style={{ margin: '0 0 8px', fontSize: 12.5 }}>{reason}</p> : null}
      <div className="row" style={{ gap: 8 }}>
        <input className="inp" readOnly value={url} onFocus={(e) => e.currentTarget.select()} aria-label="Enlace de invitación" style={{ fontSize: 12 }} />
        <button
          className="btn pri"
          onClick={async () => {
            setCopied(await copyText(url));
          }}
        >
          <Icon name={copied ? 'check' : 'copy'} size="sm" />
          {copied ? 'Copiado' : 'Copiar enlace de invitación'}
        </button>
      </div>
      <p className="faint" style={{ fontSize: 12, margin: '10px 0 0' }}>
        Sirve una sola vez y vence en {ttl}. Es personal: quien lo abra crea la contraseña de esta cuenta. Si generas otro enlace, este deja de servir.
      </p>
      <div className="row" style={{ justifyContent: 'flex-end', marginTop: 14 }}>
        <button className="btn" onClick={onClose}>
          Listo
        </button>
      </div>
    </Modal>
  );
}

function pwOk(pw: string): boolean {
  return pw.length >= 10 && pw.length <= 72 && /[A-Za-zÁÉÍÓÚÑáéíóúñ]/.test(pw) && /\d/.test(pw);
}
function genPassword(): string {
  // Unambiguous characters; 14 long with at least one letter of each case and one digit.
  const al = 'ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnpqrstuvwxyz23456789';
  const buf = new Uint32Array(14);
  for (;;) {
    crypto.getRandomValues(buf);
    const pw = Array.from(buf, (n) => al[n % al.length]).join('');
    if (/[A-Z]/.test(pw) && /[a-z]/.test(pw) && /\d/.test(pw)) return pw;
  }
}

function InviteUser({ roles, onClose, onDone }: { roles: RoleRow[]; onClose: () => void; onDone: (r: InviteResult, email: string) => void }) {
  const s = useSession();
  const platform = Boolean(s.profile?.is_platform_admin) || s.memberships.some((m) => m.active && m.role === 'admin' && m.country === null);
  const countries = useMemo(
    () => (platform ? s.allCountries : s.allCountries.filter((c) => c.code === s.country || ['admin', 'supervisor'].includes(effectiveRole(s.profile, s.memberships, c.code) ?? ''))),
    [platform, s.allCountries, s.profile, s.memberships, s.country],
  );
  const [email, setEmail] = useState('');
  const [name, setName] = useState('');
  const [country, setCountry] = useState<string>(s.country);
  const [roleId, setRoleId] = useState<string>(() => roles.find((r) => r.key === 'agent')?.id ?? '');
  const roleRow = roles.find((r) => r.id === roleId) ?? null;
  const role: Role = (roleRow?.base_role as Role) ?? 'agent';
  const [scope, setScope] = useState<Scope>({ brands: [], verticals: [], labels: [] });
  const { defs: labelDefs } = useLabelDefs();
  const [max, setMax] = useState(8);
  const [sel, setSel] = useState<string[]>([]);
  const [withPw, setWithPw] = useState(false);
  const [pw, setPw] = useState('');
  const [showPw, setShowPw] = useState(false);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState('');
  const allCountries = country === '*';
  const queues = useAsync(() => (allCountries ? Promise.resolve([]) : fetchQueues(country)), [country], []);
  const roleOptions = roles.filter((r) => r.key !== 'admin' || platform);

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    setErr('');
    const em = email.trim().toLowerCase();
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(em)) return setErr('Escribe un correo válido.');
    if (name.trim().length < 2) return setErr('Escribe el nombre completo.');
    if (withPw && !pwOk(pw)) return setErr('La contraseña debe tener al menos 10 caracteres, con letras y números.');
    setBusy(true);
    try {
      const r = await adminUsers<InviteResult>({
        action: 'invite',
        email: em,
        full_name: name.trim(),
        country: allCountries ? null : country,
        role: allCountries ? 'admin' : role,
        ...(allCountries || !roleRow ? {} : { role_id: roleRow.id, brands: scope.brands, verticals: scope.verticals, labels: scope.labels }),
        queue_ids: allCountries || role === 'campaigns' ? [] : sel,
        max_concurrent: max,
        ...(withPw ? { password: pw } : {}),
      });
      onDone(r, em);
    } catch (e2) {
      setErr(errMsg(e2));
    } finally {
      setBusy(false);
    }
  };

  return (
    <Modal title="Invitar usuario" onClose={onClose} width={560}>
      <form onSubmit={submit} noValidate>
        <p className="faint" style={{ margin: '0 0 14px', fontSize: 12.5 }}>
          {withPw
            ? 'La cuenta queda lista con la contraseña que pongas aquí. Entra con su correo y, si quiere, la cambia desde su menú.'
            : 'Le llega un correo para crear su contraseña. Entra con el rol, el país y las colas que elijas aquí.'}
        </p>
        <div className="fld">
          <label htmlFor="inv-email">Correo</label>
          <input id="inv-email" type="email" autoComplete="off" placeholder="nombre@empresa.com" value={email} onChange={(e) => setEmail(e.target.value)} autoFocus />
        </div>
        <div className="fld">
          <label htmlFor="inv-name">Nombre completo</label>
          <input id="inv-name" autoComplete="off" placeholder="Nombre y apellido" value={name} onChange={(e) => setName(e.target.value)} />
        </div>
        <div className="row wrap" style={{ gap: 10 }}>
          <div className="fld" style={{ flex: '1 1 150px' }}>
            <label htmlFor="inv-country">País</label>
            <select
              id="inv-country"
              className="sel"
              value={country}
              onChange={(e) => {
                setCountry(e.target.value);
                setSel([]);
                if (e.target.value === '*') setRoleId(roles.find((r) => r.key === 'admin')?.id ?? roleId);
              }}
            >
              {countries.map((c) => (
                <option key={c.code} value={c.code}>
                  {c.name}
                  {c.active ? '' : ' (inactivo)'}
                </option>
              ))}
              {platform ? <option value="*">Todos los países (admin de plataforma)</option> : null}
            </select>
          </div>
          <div className="fld" style={{ flex: '1 1 150px' }}>
            <label htmlFor="inv-role">Rol</label>
            <select id="inv-role" className="sel" value={roleId} disabled={allCountries} onChange={(e) => setRoleId(e.target.value)}>
              {roleOptions.map((r) => (
                <option key={r.id} value={r.id}>
                  {r.name}
                </option>
              ))}
            </select>
          </div>
          <div className="fld" style={{ flex: '0 0 110px' }}>
            <label htmlFor="inv-max">Tope</label>
            <input id="inv-max" type="number" min={0} max={50} value={max} onChange={(e) => setMax(Math.max(0, Math.min(50, Number(e.target.value) || 0)))} title="Conversaciones simultáneas" />
          </div>
        </div>
        {!allCountries ? <ScopeEditor scope={scope} onChange={setScope} labelDefs={labelDefs} isAdminRole={roleRow?.key === 'admin'} /> : null}
        {!allCountries && role !== 'campaigns' ? (
          <fieldset className="fld">
            <legend>Colas</legend>
            {queues.loading && !queues.data ? <SkeletonRows n={2} h={28} /> : null}
            {queues.error ? <ErrorState error={`No se pudieron cargar las colas: ${queues.error}`} onRetry={queues.reload} compact /> : null}
            {!queues.loading && !(queues.data ?? []).length ? <p className="faint" style={{ margin: 0, fontSize: 12.5 }}>Sin colas en este país.</p> : null}
            <div style={{ display: 'grid', gap: 6 }}>
              {(queues.data ?? []).map((qq) => (
                <label key={qq.id} className="between" style={{ fontSize: 13 }}>
                  <span>{qq.name}</span>
                  <Toggle checked={sel.includes(qq.id)} onChange={(v) => setSel((xs) => (v ? [...xs, qq.id] : xs.filter((x) => x !== qq.id)))} label={`Cola ${qq.name}`} />
                </label>
              ))}
            </div>
          </fieldset>
        ) : null}
        <div className="fld">
          <label className="between" style={{ fontSize: 13 }}>
            <span>Ponerle contraseña ahora</span>
            <Toggle checked={withPw} onChange={setWithPw} label="Ponerle contraseña ahora" />
          </label>
          {withPw ? (
            <>
              <div className="row" style={{ gap: 8, marginTop: 8 }}>
                <input
                  id="inv-pw"
                  className="inp"
                  type={showPw ? 'text' : 'password'}
                  autoComplete="new-password"
                  placeholder="Mínimo 10 caracteres, letras y números"
                  value={pw}
                  onChange={(e) => setPw(e.target.value)}
                  aria-label="Contraseña inicial"
                />
                <button type="button" className="btn" onClick={() => setShowPw((v) => !v)}>
                  {showPw ? 'Ocultar' : 'Ver'}
                </button>
                <button
                  type="button"
                  className="btn"
                  onClick={() => {
                    setPw(genPassword());
                    setShowPw(true);
                  }}
                >
                  Generar
                </button>
              </div>
              <p className="faint" style={{ margin: '6px 0 0', fontSize: 12 }}>
                No se envía correo. Pásale la contraseña por un canal privado; Kenex no la vuelve a mostrar.
              </p>
            </>
          ) : null}
        </div>
        {err ? (
          <div className="auth-err" role="alert">
            <Icon name="alert" size="sm" />
            <span>{err}</span>
          </div>
        ) : null}
        <div className="row" style={{ justifyContent: 'flex-end' }}>
          <button type="button" className="btn" onClick={onClose}>
            Cancelar
          </button>
          <button type="submit" className="btn pri" disabled={busy}>
            <Icon name={withPw ? 'check' : 'mail'} size="sm" />
            {busy ? (withPw ? 'Creando…' : 'Invitando…') : withPw ? 'Crear usuario' : 'Enviar invitación'}
          </button>
        </div>
      </form>
    </Modal>
  );
}

function EditUser({ member, queues, roles, onClose, onSaved, onShareLink }: { member: TeamMember; queues: Queue[]; roles: RoleRow[]; onClose: () => void; onSaved: () => void; onShareLink: (s: ShareState) => void }) {
  const s = useSession();
  const toast = useToast();
  const isSelf = member.profile.id === s.userId;
  const [busy, setBusy] = useState(false);
  const [rows, setRows] = useState<Membership[]>(member.memberships);
  const [qm, setQm] = useState(member.queues);
  const [active, setActive] = useState(member.profile.active && member.memberships.some((x) => x.active));
  const [email, setEmail] = useState(member.profile.email ?? '');
  const { defs: labelDefs } = useLabelDefs();
  const canEditUsers = s.can('usuarios', 'edit');
  const roleKey = (r: Membership) => roles.find((x) => x.id === r.role_id)?.key ?? null;
  // the queues listed are this country's, so the scope that applies is this country's membership (or the global one)
  const scopeRow = rows.find((r) => r.country === s.country) ?? rows.find((r) => !r.country);

  const resetAccess = async () => {
    setBusy(true);
    try {
      const r = await adminUsers<InviteResult>({ action: 'send_reset', user_id: member.profile.id });
      if (r.email_status === 'sent') toast(`Enviamos un enlace para crear contraseña nueva a ${member.profile.email ?? 'su correo'}`);
      else if (r.reset_url) onShareLink({ email: member.profile.email ?? '', url: r.reset_url, ttl: r.link_ttl ?? '1 hora', reason: r.email_message });
      else toast(`No se pudo enviar el correo: ${r.email_message ?? 'error'}. Un administrador de plataforma puede generar el enlace.`, 'err');
    } catch (e) {
      toast(errMsg(e), 'err');
    } finally {
      setBusy(false);
    }
  };
  const toggleAccount = async () => {
    const next = !active;
    if (!next && !window.confirm(`¿Desactivar a ${member.profile.full_name ?? member.profile.email}? No podrá entrar ni recibir conversaciones hasta que la reactives.`)) return;
    setBusy(true);
    try {
      // reactivating from here also gives back the access in this country (a cancelled invitation turns it off)
      await adminUsers({ action: next ? 'reactivate' : 'deactivate', user_id: member.profile.id, ...(next ? { country: s.country } : {}) });
      if (next) setRows((xs) => xs.map((x) => (x.country === s.country ? { ...x, active: true } : x)));
      setActive(next);
      toast(next ? 'Cuenta reactivada' : 'Cuenta desactivada');
      onSaved();
    } catch (e) {
      toast(errMsg(e), 'err');
    } finally {
      setBusy(false);
    }
  };

  const saveEmail = async () => {
    const em = email.trim().toLowerCase();
    if (!em || em === (member.profile.email ?? '').toLowerCase()) return;
    setBusy(true);
    try {
      await adminUsers({ action: 'change_email', user_id: member.profile.id, email: em });
      toast(`Correo corregido: ${em}. Entra con ese correo y su misma contraseña.`);
      onSaved();
    } catch (e) {
      toast(errMsg(e), 'err');
    } finally {
      setBusy(false);
    }
  };
  const deleteAccount = async () => {
    if (!window.confirm(`¿Eliminar por completo la cuenta de ${member.profile.full_name ?? member.profile.email}? Solo se puede si nunca entró a Kenex. Después podrás crearla de nuevo con el correo correcto.`)) return;
    setBusy(true);
    try {
      await adminUsers({ action: 'delete_unused', user_id: member.profile.id });
      toast('Cuenta eliminada');
      onSaved();
      onClose();
    } catch (e) {
      toast(errMsg(e), 'err');
    } finally {
      setBusy(false);
    }
  };

  const patch = (id: string, p: Partial<Membership>) => setRows((xs) => xs.map((x) => (x.id === id ? { ...x, ...p } : x)));
  const saveMemberships = async () => {
    setBusy(true);
    try {
      const same = (a?: string[] | null, b?: string[] | null) => (a ?? []).slice().sort().join(',') === (b ?? []).slice().sort().join(',');
      for (const r of rows) {
        const orig = member.memberships.find((x) => x.id === r.id);
        if (!orig) continue;
        const admin = roleKey(r) === 'admin';
        const brands = admin || !r.brands?.length ? null : r.brands;
        const verticals = admin || !r.verticals?.length ? null : r.verticals;
        const labels = admin || !r.labels?.length ? null : r.labels;
        const p: Parameters<typeof updateMembership>[1] = {};
        if (orig.role_id !== r.role_id && r.role_id) p.role_id = r.role_id;
        if (orig.max_concurrent !== r.max_concurrent) p.max_concurrent = r.max_concurrent;
        if (orig.active !== r.active) p.active = r.active;
        if (!same(orig.brands, brands)) p.brands = brands;
        if (!same(orig.verticals, verticals)) p.verticals = verticals;
        if (!same(orig.labels, labels)) p.labels = labels;
        if (Object.keys(p).length) await updateMembership(r.id, p);
      }
      onSaved();
      onClose();
    } catch (e) {
      toast(`No se pudo guardar: ${errMsg(e)}`, 'err');
    } finally {
      setBusy(false);
    }
  };
  const toggleQueue = async (queueId: string, active: boolean) => {
    const existing = qm.find((x) => x.queue_id === queueId);
    try {
      await setQueueMember(queueId, member.profile.id, existing, active);
      setQm((xs) => (existing ? xs.map((x) => (x.queue_id === queueId ? { ...x, active } : x)) : [...xs, { id: `tmp-${queueId}`, queue_id: queueId, user_id: member.profile.id, active, last_assigned_at: null }]));
      onSaved();
    } catch (e) {
      toast(`No se pudo cambiar la cola: ${errMsg(e)}`, 'err');
    }
  };

  return (
    <Modal title={member.profile.full_name ?? member.profile.email ?? 'Usuario'} onClose={onClose} width={560}>
      <h4 style={{ margin: '0 0 8px' }}>Rol y tope</h4>
      {rows.map((r) => (
        <div key={r.id} style={{ marginBottom: 6 }}>
        <div className="row wrap" style={{ gap: 8, marginBottom: 10 }}>
          <span className="tag">{r.country ?? 'Todos los países'}</span>
          <select className="sel" style={{ width: 190 }} value={r.role_id ?? ''} disabled={!canEditUsers || isSelf || !roles.length} onChange={(e) => patch(r.id, { role_id: e.target.value })} aria-label="Rol">
            {!r.role_id ? <option value="">{ROLE_LABEL[r.role]}</option> : null}
            {roles.map((x) => (
              <option key={x.id} value={x.id} disabled={x.key === 'admin' && !s.profile?.is_platform_admin}>
                {x.name}
              </option>
            ))}
          </select>
          <label className="row" style={{ gap: 6, fontSize: 12.5 }}>
            Tope
            <input
              className="inp"
              type="number"
              min={0}
              max={50}
              style={{ width: 72 }}
              value={r.max_concurrent}
              disabled={!canEditUsers}
              onChange={(e) => patch(r.id, { max_concurrent: Math.max(0, Math.min(50, Number(e.target.value) || 0)) })}
            />
          </label>
          <label className="row" style={{ gap: 6, fontSize: 12.5 }}>
            <Toggle checked={r.active} onChange={(v) => patch(r.id, { active: v })} label="Membresía activa" disabled={!canEditUsers || isSelf} />
            Activa
          </label>
        </div>
        {r.country ? (
          <>
            <h4 style={{ margin: '4px 0 8px' }}>Alcance</h4>
            <ScopeEditor
              scope={scopeOf(r)}
              onChange={(sc) => patch(r.id, { brands: sc.brands.length ? sc.brands : null, verticals: sc.verticals.length ? sc.verticals : null, labels: sc.labels.length ? sc.labels : null })}
              disabled={!canEditUsers || isSelf}
              labelDefs={labelDefs}
              isAdminRole={roleKey(r) === 'admin'}
            />
          </>
        ) : null}
        </div>
      ))}
      {isSelf ? <p className="faint" style={{ fontSize: 12 }}>No puedes cambiar tu propio rol, tu alcance ni desactivarte.</p> : null}
      <h4 style={{ margin: '14px 0 8px' }}>Colas</h4>
      {!queues.length ? <p className="faint">Sin colas en este país.</p> : null}
      <div style={{ display: 'grid', gap: 6, marginBottom: 14 }}>
        {queues.map((q) => {
          const on = qm.some((x) => x.queue_id === q.id && x.active);
          const gap = on && scopeRow && roleKey(scopeRow) !== 'admin' ? queueScopeGap(scopeOf(scopeRow), q) : null;
          return (
            <label key={q.id} className="between" style={{ fontSize: 13 }}>
              <span>
                {q.name}
                {gap ? (
                  <span className="hint" style={{ display: 'block', color: 'var(--warn)' }}>
                    Su alcance no incluye {gap}: no le llegarán conversaciones de esta cola.
                  </span>
                ) : null}
              </span>
              <Toggle checked={on} onChange={(v) => toggleQueue(q.id, v)} label={`Cola ${q.name}`} disabled={!canEditUsers} />
            </label>
          );
        })}
      </div>
      {canEditUsers && !isSelf ? (
        <>
          <h4 style={{ margin: '0 0 8px' }}>Cuenta</h4>
          <div className="row wrap" style={{ gap: 8, marginBottom: 14 }}>
            <button className="btn sm" onClick={resetAccess} disabled={busy || !active}>
              <Icon name="key" size="xs" />
              Reenviar acceso (restablecer contraseña)
            </button>
            <button className={active ? 'btn sm danger' : 'btn sm ok'} onClick={toggleAccount} disabled={busy}>
              <Icon name={active ? 'slash' : 'restore'} size="xs" />
              {active ? 'Desactivar cuenta' : 'Reactivar cuenta'}
            </button>
            {!active && s.can('usuarios', 'delete') ? (
              <button className="btn sm danger" onClick={deleteAccount} disabled={busy} title="Solo cuentas que nunca entraron a Kenex (un error o un duplicado)">
                <Icon name="trash" size="xs" />
                Eliminar cuenta
              </button>
            ) : null}
          </div>
          <label htmlFor="edit-email" style={{ fontSize: 12.5, fontWeight: 600 }}>
            Correo
          </label>
          <div className="row" style={{ gap: 8, marginBottom: 4 }}>
            <input id="edit-email" className="inp" type="email" autoComplete="off" value={email} onChange={(e) => setEmail(e.target.value)} disabled={busy} style={{ flex: 1 }} />
            <button className="btn sm" onClick={saveEmail} disabled={busy || !email.trim() || email.trim().toLowerCase() === (member.profile.email ?? '').toLowerCase()}>
              Corregir correo
            </button>
          </div>
          <p className="faint" style={{ fontSize: 12, margin: '0 0 14px' }}>
            Para un correo mal escrito: la cuenta conserva su contraseña, rol y colas. Si la persona ya entró a Kenex, solo un administrador de plataforma puede cambiarlo.
          </p>
        </>
      ) : null}
      <div className="row" style={{ justifyContent: 'flex-end' }}>
        <button className="btn" onClick={onClose}>
          Cerrar
        </button>
        <button className="btn pri" onClick={saveMemberships} disabled={busy || !canEditUsers}>
          {busy ? 'Guardando…' : 'Guardar cambios'}
        </button>
      </div>
    </Modal>
  );
}
