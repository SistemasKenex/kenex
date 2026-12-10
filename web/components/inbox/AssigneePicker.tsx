'use client';
// Change the advisor from the conversation header (Gabriel, 6-dic-2026): click the assignee, pick another active advisor
// or send it back to the queue. Admin/supervisor of the country, or the advisor who holds it (reassign_conversation,
// 0445). The list comes from conversation_transfer_targets: connected, absent and open load for each person.
import { useEffect, useRef, useState } from 'react';
import { Icon } from '../Icon';
import { Avatar } from '../ui';
import { fetchTransferTargets, type TransferTarget } from '@/lib/data/conversations';
import { errMsg, fmt, norm } from '@/lib/format';

const ROLE_LABEL: Record<string, string> = { admin: 'Admin', supervisor: 'Supervisor', agent: 'Asesor' };

interface Props {
  conversationId: string;
  assigneeId: string | null;
  assigneeName: string | null;
  mine: boolean;
  canChange: boolean;
  busy: boolean;
  onPick: (userId: string | null, name: string | null) => void;
  /** 0502/0546: «Pasar a <otra marca>», to a person of that team or to its round robin (the advisor who holds it or a supervisor) */
  otherBrand?: { key: string; name: string } | null;
  onBrand?: (brand: string, userId: string | null, name: string | null) => void;
}

export function AssigneePicker({ conversationId, assigneeId, assigneeName, mine, canChange, busy, onPick, otherBrand, onBrand }: Props) {
  const [open, setOpen] = useState(false);
  const [list, setList] = useState<TransferTarget[] | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const [q, setQ] = useState('');
  // second step of «Pasar a <otra marca>»: the menu lists that brand's team (Kenex, PEN-15671)
  const [brandView, setBrandView] = useState(false);
  const otherKey = otherBrand?.key ?? null; // a stable value: the parent builds a new object on every render
  const wrap = useRef<HTMLDivElement>(null);
  const btn = useRef<HTMLButtonElement>(null);
  const menu = useRef<HTMLDivElement>(null);
  const label = assigneeId ? (mine ? 'Tú' : (assigneeName ?? 'Asignada').split(' ')[0]) : 'Sin asignar';

  // load on every open: presence and load change by the minute
  useEffect(() => {
    if (!open) return;
    let alive = true;
    // eslint-disable-next-line react-hooks/set-state-in-effect -- reset before the fetch of this opening
    setErr(null);
    setList(null);
    setQ('');
    fetchTransferTargets(conversationId, brandView && otherKey ? otherKey : undefined)
      .then((r) => alive && setList(r))
      .catch((e) => alive && setErr(errMsg(e)));
    return () => {
      alive = false;
    };
  }, [open, conversationId, brandView, otherKey]);
  useEffect(() => {
    // eslint-disable-next-line react-hooks/set-state-in-effect -- every opening starts at the first step
    if (!open) setBrandView(false);
  }, [open]);

  useEffect(() => {
    if (!open) return;
    const items = () => Array.from(menu.current?.querySelectorAll<HTMLElement>('[role^="menuitem"]:not([disabled]), input') ?? []);
    const down = (e: MouseEvent) => wrap.current && !wrap.current.contains(e.target as Node) && setOpen(false);
    const key = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        setOpen(false);
        btn.current?.focus();
        return;
      }
      if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
        e.preventDefault();
        const l = items();
        const i = l.indexOf(document.activeElement as HTMLElement);
        l[(i + (e.key === 'ArrowDown' ? 1 : -1) + l.length) % l.length]?.focus();
      }
      if (e.key === 'Tab') setOpen(false);
    };
    document.addEventListener('mousedown', down);
    document.addEventListener('keydown', key);
    return () => {
      document.removeEventListener('mousedown', down);
      document.removeEventListener('keydown', key);
    };
  }, [open]);

  if (!canChange)
    return assigneeId ? (
      <span className="btn sm" style={{ cursor: 'default' }} title={`Asignada a ${assigneeName ?? 'otro asesor'}`}>
        <Avatar name={assigneeName ?? '?'} size="xs" />
        <span>{label}</span>
      </span>
    ) : null;

  const pick = (id: string | null, name: string | null) => {
    setOpen(false);
    setQ('');
    btn.current?.focus();
    if (brandView && otherBrand && onBrand) onBrand(otherBrand.key, id, name);
    else if (id !== assigneeId) onPick(id, name);
  };
  const shown = (list ?? []).filter((t) => !q || norm(t.full_name).includes(norm(q)));
  // connected first, then by name; the current one stays where it falls (marked)
  shown.sort((a, b) => Number(b.online && !b.absent) - Number(a.online && !a.absent) || a.full_name.localeCompare(b.full_name, 'es'));

  return (
    <div className="stpick-wrap" ref={wrap}>
      <button
        ref={btn}
        type="button"
        className="btn sm"
        aria-haspopup="menu"
        aria-expanded={open}
        aria-label={`Asesor: ${assigneeId ? (assigneeName ?? 'asignada') : 'sin asignar'}. Cambiar asesor`}
        title={assigneeId ? `Asignada a ${assigneeName ?? 'otro asesor'} · cambiar` : 'Asignar a un asesor'}
        onClick={() => setOpen((o) => !o)}
        disabled={busy}
      >
        {assigneeId ? <Avatar name={assigneeName ?? '?'} size="xs" /> : <Icon name="user" size="sm" />}
        <span>{assigneeId ? label : 'Asignar'}</span>
        <Icon name="down" size="xs" />
      </button>
      {open ? (
        <div className="stmenu asgmenu" role="menu" aria-label="Asignar a" ref={menu}>
          {brandView && otherBrand ? (
            <button type="button" role="menuitem" className="hd hd-back" onClick={() => setBrandView(false)} aria-label="Volver">
              <Icon name="right" size="xs" />
              Pasar a alguien de {otherBrand.name}
            </button>
          ) : (
            <div className="hd">{assigneeId ? 'Pasar a otro asesor' : 'Asignar a'}</div>
          )}
          {(list?.length ?? 0) > 8 ? (
            <input className="inp" style={{ height: 30, fontSize: 12.5, margin: '0 4px 6px', width: 'calc(100% - 8px)' }} placeholder="Buscar asesor…" value={q} onChange={(e) => setQ(e.target.value)} autoFocus aria-label="Buscar asesor" />
          ) : null}
          {err ? <div className="faint" style={{ padding: '6px 8px', fontSize: 12.5, color: 'var(--bad)' }}>No se pudo cargar: {err}</div> : null}
          {!list && !err ? <div className="faint" style={{ padding: '6px 8px', fontSize: 12.5 }}>Cargando asesores…</div> : null}
          <div className="asglist">
            {shown.map((t) => {
              const avail = t.online && !t.absent;
              return (
                <button key={t.user_id} type="button" role="menuitemradio" aria-checked={t.is_current} onClick={() => pick(t.user_id, t.full_name)} title={`${t.full_name} · ${ROLE_LABEL[t.role ?? ''] ?? t.role ?? ''} · ${t.absent ? 'ausente' : t.online ? 'conectado' : 'desconectado'} · ${fmt(t.open_count)} abiertas`}>
                  <span className="d" style={{ background: t.absent ? 'var(--warn)' : avail ? 'var(--ok)' : 'var(--line)' }} aria-hidden="true" />
                  <span className="lb">
                    {t.full_name}
                    <span className="faint" style={{ fontWeight: 400, fontSize: 11.5 }}>
                      {' '}
                      · {t.absent ? 'ausente' : avail ? 'conectado' : 'desconectado'} · {fmt(t.open_count)} abiertas
                    </span>
                  </span>
                  {t.is_current && !brandView ? <Icon name="check" size="xs" /> : null}
                </button>
              );
            })}
            {list && !shown.length ? <div className="faint" style={{ padding: '6px 8px', fontSize: 12.5 }}>Nadie coincide.</div> : null}
          </div>
          {brandView && otherBrand ? (
            <>
              <div className="sep" role="separator" />
              <button type="button" role="menuitem" onClick={() => pick(null, null)} title={`Sin elegir a nadie: el reparto de ${otherBrand.name} la asigna a quien siga`}>
                <Icon name="inbox" size="xs" />
                <span className="lb">Al reparto de {otherBrand.name}</span>
              </button>
            </>
          ) : null}
          {assigneeId && !brandView ? (
            <>
              <div className="sep" role="separator" />
              <button type="button" role="menuitem" onClick={() => pick(null, null)} title="Queda sin asesor; el reparto automático la asigna a quien siga">
                <Icon name="inbox" size="xs" />
                <span className="lb">Devolver a la cola</span>
              </button>
            </>
          ) : null}
          {otherBrand && onBrand && !brandView ? (
            <>
              <div className="sep" role="separator" />
              <button
                type="button"
                role="menuitem"
                onClick={() => setBrandView(true)}
                title={`Es de ${otherBrand.name}: elige a quién de ${otherBrand.name} se la pasas, o déjala al reparto`}
              >
                <Icon name="swap" size="xs" />
                <span className="lb">Pasar a {otherBrand.name}…</span>
                <Icon name="right" size="xs" />
              </button>
            </>
          ) : null}
        </div>
      ) : null}
    </div>
  );
}
