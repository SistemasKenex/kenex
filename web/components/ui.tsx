'use client';
import { createContext, useCallback, useContext, useEffect, useRef, useState, type InputHTMLAttributes, type ReactNode } from 'react';
import { Icon, type IconName } from './Icon';
import { avColor, fmt, initials } from '@/lib/format';
import type { PasswordRule } from '@/lib/password';
import { brandLabel, CHANNEL_CLASS, CHANNEL_LABEL, VERTICAL_CLASS, VERTICAL_LABEL } from '@/lib/labels';
import type { ChannelKind, Vertical } from '@/lib/types';

export function Avatar({ name, size, ai }: { name?: string | null; size?: 'xs' | 'sm' | 'lg'; ai?: boolean }) {
  if (ai)
    return (
      <span className={['av', size, 'ia'].filter(Boolean).join(' ')} aria-hidden="true">
        <Icon name="spark" size="xs" />
      </span>
    );
  return (
    <span className={['av', size].filter(Boolean).join(' ')} style={{ background: avColor(name) }} aria-hidden="true">
      {initials(name)}
    </span>
  );
}

export function Chan({ kind, title = true }: { kind: ChannelKind; title?: boolean }) {
  const c = CHANNEL_CLASS[kind] ?? 'web';
  return (
    <span className={`chan ${c}`} title={title ? CHANNEL_LABEL[kind] : undefined} role="img" aria-label={CHANNEL_LABEL[kind]}>
      <Icon name={c} />
    </span>
  );
}

export function Vert({ v, dotOnly, label }: { v: Vertical | null | undefined; dotOnly?: boolean; label?: string }) {
  if (!v || !VERTICAL_CLASS[v]) return null;
  return (
    <span className={`vert ${VERTICAL_CLASS[v]}`} style={dotOnly ? { gap: 0 } : undefined}>
      <i />
      {dotOnly ? null : (label ?? VERTICAL_LABEL[v])}
    </span>
  );
}

export function BrandTag({ brand }: { brand: string | null | undefined }) {
  if (!brand) return null;
  return <span className="brandtag">{brandLabel(brand)}</span>;
}

export function Toggle({ checked, onChange, label, disabled }: { checked: boolean; onChange: (v: boolean) => void; label: string; disabled?: boolean }) {
  return (
    <button
      type="button"
      className="toggle"
      role="switch"
      aria-checked={checked}
      aria-label={label}
      disabled={disabled}
      style={disabled ? { opacity: 0.5, cursor: 'not-allowed' } : undefined}
      onClick={() => !disabled && onChange(!checked)}
    />
  );
}

type PasswordInputProps = Omit<InputHTMLAttributes<HTMLInputElement>, 'type'> & {
  id: string;
  /** Controlled visibility, for forms that reveal the value on their own (e.g. after generating one). */
  visible?: boolean;
  onVisibleChange?: (v: boolean) => void;
};

/** Password field with an eye button to show or hide what was typed. The button is a real button: Tab reaches it and
 *  Enter or Space toggles it; it keeps the caret in the field when clicked with the mouse. */
export function PasswordInput({ id, visible, onVisibleChange, className, ...rest }: PasswordInputProps) {
  const [own, setOwn] = useState(false);
  const shown = visible ?? own;
  const toggle = () => (onVisibleChange ? onVisibleChange(!shown) : setOwn(!shown));
  return (
    <span className="pw-field">
      <input {...rest} id={id} className={className} type={shown ? 'text' : 'password'} autoCapitalize="none" autoCorrect="off" spellCheck={false} />
      <button
        type="button"
        className="pw-eye"
        aria-label={shown ? 'Ocultar contraseña' : 'Mostrar contraseña'}
        aria-pressed={shown}
        aria-controls={id}
        title={shown ? 'Ocultar contraseña' : 'Mostrar contraseña'}
        onMouseDown={(e) => e.preventDefault()}
        onClick={toggle}
      >
        <Icon name={shown ? 'eyeOff' : 'eye'} size="sm" />
      </button>
    </span>
  );
}

/** Checklist of what a new password still needs (rules come from `passwordRules`). */
export function PasswordRules({ id, rules }: { id: string; rules: PasswordRule[] }) {
  return (
    <ul id={id} className="pw-rules" aria-label="Requisitos de la contraseña">
      {rules.map((r) => (
        <li key={r.label} className={r.ok ? 'ok' : undefined}>
          <Icon name={r.ok ? 'check' : 'info'} size="xs" />
          <span>{r.label}</span>
        </li>
      ))}
    </ul>
  );
}

// ---------- States ----------
export function Loading({ label = 'Cargando…', inline }: { label?: string; inline?: boolean }) {
  return (
    <div className={inline ? 'st-loading inline' : 'st-loading'} role="status" aria-live="polite">
      <span className="spinner" aria-hidden="true" />
      <span>{label}</span>
    </div>
  );
}
export function SkeletonRows({ n = 6, h = 56 }: { n?: number; h?: number }) {
  return (
    <div aria-hidden="true">
      {Array.from({ length: n }).map((_, i) => (
        <div key={i} className="skel-row" style={{ height: h }}>
          <span className="skel skel-av" />
          <span style={{ flex: 1 }}>
            <span className="skel" style={{ width: '55%' }} />
            <span className="skel" style={{ width: '85%', marginTop: 8 }} />
          </span>
        </div>
      ))}
    </div>
  );
}
export function Empty({ icon = 'inbox', title, children, action }: { icon?: IconName; title: string; children?: ReactNode; action?: ReactNode }) {
  return (
    <div className="st-empty">
      <span className="st-ico">
        <Icon name={icon} size="lg" />
      </span>
      <p className="st-t">{title}</p>
      {children ? <p className="st-d">{children}</p> : null}
      {action}
    </div>
  );
}
export function ErrorState({ error, onRetry, compact }: { error: string; onRetry?: () => void; compact?: boolean }) {
  return (
    <div className={compact ? 'st-error compact' : 'st-error'} role="alert">
      <Icon name="alert" size="sm" />
      <span style={{ flex: 1, minWidth: 0 }}>{error}</span>
      {onRetry ? (
        <button type="button" className="btn xs" onClick={onRetry}>
          <Icon name="refresh" size="xs" />
          Reintentar
        </button>
      ) : null}
    </div>
  );
}

// ---------- Toasts ----------
type Toast = { id: number; msg: string; kind: 'ok' | 'err' };
const ToastCtx = createContext<(msg: string, kind?: 'ok' | 'err') => void>(() => {});
export function useToast() {
  return useContext(ToastCtx);
}
export function ToastProvider({ children }: { children: ReactNode }) {
  const [items, setItems] = useState<Toast[]>([]);
  const seq = useRef(0);
  const push = useCallback((msg: string, kind: 'ok' | 'err' = 'ok') => {
    const id = ++seq.current;
    setItems((x) => [...x, { id, msg, kind }]);
    setTimeout(() => setItems((x) => x.filter((t) => t.id !== id)), kind === 'err' ? 6000 : 3000);
  }, []);
  return (
    <ToastCtx.Provider value={push}>
      {children}
      <div id="toasts" aria-live="polite">
        {items.map((t) => (
          <div key={t.id} className={`toast ${t.kind === 'err' ? 'err' : ''}`}>
            <Icon name={t.kind === 'err' ? 'alert' : 'check'} size="sm" />
            <span>{t.msg}</span>
          </div>
        ))}
      </div>
    </ToastCtx.Provider>
  );
}

// ---------- Modal ----------
export function Modal({ title, onClose, children, width }: { title: string; onClose: () => void; children: ReactNode; width?: number }) {
  useEffect(() => {
    const k = (e: KeyboardEvent) => e.key === 'Escape' && onClose();
    window.addEventListener('keydown', k);
    return () => window.removeEventListener('keydown', k);
  }, [onClose]);
  return (
    <div className="scrim" onMouseDown={(e) => e.target === e.currentTarget && onClose()}>
      <div className="modal" role="dialog" aria-modal="true" aria-label={title} style={width ? { width } : undefined}>
        <div className="mh">
          <h3>{title}</h3>
          <button type="button" className="iconbtn" onClick={onClose} aria-label="Cerrar">
            <Icon name="x" />
          </button>
        </div>
        <div className="mb">{children}</div>
      </div>
    </div>
  );
}

/** Left side of a modal footer: why the main button is blocked, written out (a long form can hide the empty field above
 *  the fold and a tooltip never shows on touch), or else an optional note. */
export function FooterNote({ blocker, children }: { blocker?: string | null; children?: ReactNode }) {
  if (!blocker && !children) return null;
  return (
    <span className={blocker ? 'hint blocker' : 'hint'} role={blocker ? 'status' : undefined} style={{ marginRight: 'auto' }}>
      {blocker || children}
    </span>
  );
}

/** «12 / 50»: a count against its limit. */
export function Ratio({ n, of }: { n: number; of: number }) {
  return (
    <>
      <b className="tnum">{fmt(n)}</b>
      <span className="faint"> / {fmt(of)}</span>
    </>
  );
}

// ---------- Notice: discreet notification in the bottom-right corner (does not block the screen) ----------
export function Notice({ title, onClose, children, testId }: { title: string; onClose: () => void; children: ReactNode; testId?: string }) {
  return (
    <section className="notice" role="status" aria-live="polite" aria-label={title} data-testid={testId}>
      <div className="notice-h">
        <Icon name="alert" size="sm" />
        <b>{title}</b>
        <button type="button" className="iconbtn" onClick={onClose} aria-label="Cerrar aviso">
          <Icon name="x" size="sm" />
        </button>
      </div>
      <div className="notice-b">{children}</div>
    </section>
  );
}

// ---------- Popover menu anchored to a button ----------
export function Menu({
  button,
  children,
  align = 'left',
  drop = 'down',
  label,
}: {
  button: ReactNode;
  children: (close: () => void) => ReactNode;
  align?: 'left' | 'right';
  /** 'up' opens above the button (menu foot) */
  drop?: 'down' | 'up';
  label: string;
}) {
  const [open, setOpen] = useState(false);
  const ref = useRef<HTMLSpanElement>(null);
  useEffect(() => {
    if (!open) return;
    const h = (e: MouseEvent) => ref.current && !ref.current.contains(e.target as Node) && setOpen(false);
    const k = (e: KeyboardEvent) => e.key === 'Escape' && setOpen(false);
    document.addEventListener('mousedown', h);
    document.addEventListener('keydown', k);
    return () => {
      document.removeEventListener('mousedown', h);
      document.removeEventListener('keydown', k);
    };
  }, [open]);
  return (
    <span ref={ref} style={{ position: 'relative', display: 'inline-flex' }}>
      <span onClick={() => setOpen((o) => !o)} aria-haspopup="menu" aria-expanded={open} aria-label={label} style={{ display: 'inline-flex' }}>
        {button}
      </span>
      {open ? (
        <div className="pop" role="menu" style={{ [drop === 'up' ? 'bottom' : 'top']: 'calc(100% + 6px)', [align]: 0 }}>
          {children(() => setOpen(false))}
        </div>
      ) : null}
    </span>
  );
}

/** Small "Load more" footer for keyset lists. */
export function LoadMore({ hasMore, loading, onMore }: { hasMore: boolean; loading: boolean; onMore: () => void }) {
  if (!hasMore) return null;
  return (
    <div style={{ padding: 14, textAlign: 'center' }}>
      <button type="button" className="btn sm ghost" onClick={onMore} disabled={loading}>
        {loading ? 'Cargando…' : 'Cargar más'}
      </button>
    </div>
  );
}

/**
 * Footer of a paged list (Pedidos, Almacén): «Mostrando 1–100 de 708 pedidos», previous / next and «Por página».
 * `page` starts at 0; the parent goes back to page 0 when a filter, the search or the order changes.
 */
export function Pager({
  page,
  pageSize,
  total,
  onPage,
  onPageSize,
  sizes,
  noun = 'resultados',
  loading,
}: {
  page: number;
  pageSize: number;
  total: number;
  onPage: (page: number) => void;
  onPageSize: (size: number) => void;
  sizes: readonly number[];
  noun?: string;
  loading?: boolean;
}) {
  const pages = Math.max(1, Math.ceil(total / pageSize));
  const from = total ? page * pageSize + 1 : 0;
  const to = Math.min(total, (page + 1) * pageSize);
  return (
    <nav className="pager" aria-label="Páginas">
      <span className="pager-range tnum" aria-live="polite">
        {total ? (
          <>
            Mostrando <b>{fmt(from)}–{fmt(to)}</b> de <b>{fmt(total)}</b> {noun}
          </>
        ) : (
          `Sin ${noun}`
        )}
      </span>
      <span className="pager-nav">
        <button type="button" className="btn sm" onClick={() => onPage(page - 1)} disabled={page <= 0 || loading} aria-label="Página anterior">
          <Icon name="right" size="sm" className="pager-prev" />
          <span className="pager-txt">Anterior</span>
        </button>
        <span className="pager-pos tnum">
          Página {fmt(page + 1)} de {fmt(pages)}
        </span>
        <button type="button" className="btn sm" onClick={() => onPage(page + 1)} disabled={page + 1 >= pages || loading} aria-label="Página siguiente">
          <span className="pager-txt">Siguiente</span>
          <Icon name="right" size="sm" />
        </button>
      </span>
      <label className="pager-size">
        <span>Por página</span>
        <select value={pageSize} onChange={(e) => onPageSize(Number(e.target.value))}>
          {sizes.map((n) => (
            <option key={n} value={n}>
              {n}
            </option>
          ))}
        </select>
      </label>
    </nav>
  );
}

export type SortDir = 'asc' | 'desc';
/** Sortable table header (Reparto, Alertas): click sorts by the column; another click flips the order. */
export function SortTh<K extends string>({ k, label, sort, onSort, right }: { k: K; label: string; sort: { key: K; dir: SortDir }; onSort: (k: K) => void; right?: boolean }) {
  const on = sort.key === k;
  return (
    <th aria-sort={on ? (sort.dir === 'asc' ? 'ascending' : 'descending') : 'none'} className={right ? 'r' : undefined} style={right ? { textAlign: 'right' } : undefined}>
      <button type="button" className={`th-sort ${on ? 'on' : ''}`} onClick={() => onSort(k)} title="Ordenar">
        {label}
        <Icon name={on ? (sort.dir === 'asc' ? 'up' : 'down') : 'sort'} size="xs" />
      </button>
    </th>
  );
}
