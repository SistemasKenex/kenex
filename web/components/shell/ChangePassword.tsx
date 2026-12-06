'use client';
// «Cambiar mi contraseña» from the user menu. Re-checks the current password before updating it, so an open
// session left on a shared computer is not enough to take the account over.
import { useState, type FormEvent } from 'react';
import { Icon } from '../Icon';
import { Modal } from '../ui';
import { supabase } from '@/lib/supabase/client';

function pwOk(pw: string): boolean {
  return pw.length >= 10 && pw.length <= 72 && /[A-Za-zÁÉÍÓÚÑáéíóúñ]/.test(pw) && /\d/.test(pw);
}

function friendly(m: string): string {
  if (/invalid login credentials/i.test(m)) return 'La contraseña actual no es correcta.';
  if (/same.*password|different from the old/i.test(m)) return 'La contraseña nueva debe ser distinta de la actual.';
  if (/weak|pwned|password.*(short|least)/i.test(m)) return 'La contraseña es muy débil o aparece en filtraciones conocidas. Elige otra.';
  if (/rate|too many/i.test(m)) return 'Demasiados intentos. Espera un momento y vuelve a probar.';
  return m || 'No se pudo cambiar la contraseña. Intenta de nuevo.';
}

export function ChangePassword({ email, onClose, onDone }: { email: string; onClose: () => void; onDone: () => void }) {
  const [cur, setCur] = useState('');
  const [pw, setPw] = useState('');
  const [pw2, setPw2] = useState('');
  const [show, setShow] = useState(false);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState('');
  const rules = [
    { ok: pw.length >= 10, label: 'Al menos 10 caracteres' },
    { ok: /[A-Za-zÁÉÍÓÚÑáéíóúñ]/.test(pw) && /\d/.test(pw), label: 'Letras y números' },
    { ok: pw.length > 0 && pw === pw2, label: 'Las dos contraseñas coinciden' },
  ];

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    setErr('');
    if (!cur) return setErr('Escribe tu contraseña actual.');
    if (!pwOk(pw) || pw !== pw2) return setErr('Revisa los requisitos de la contraseña nueva.');
    setBusy(true);
    try {
      const sb = supabase();
      const check = await sb.auth.signInWithPassword({ email, password: cur });
      if (check.error) throw check.error;
      const { error } = await sb.auth.updateUser({ password: pw });
      if (error) throw error;
      onDone();
    } catch (e2) {
      setErr(friendly(e2 instanceof Error ? e2.message : String(e2)));
    } finally {
      setBusy(false);
    }
  };

  return (
    <Modal title="Cambiar mi contraseña" onClose={onClose} width={440}>
      <form onSubmit={submit} noValidate>
        <div className="fld">
          <label htmlFor="cp-cur">Contraseña actual</label>
          <input id="cp-cur" type={show ? 'text' : 'password'} autoComplete="current-password" value={cur} onChange={(e) => setCur(e.target.value)} autoFocus />
        </div>
        <div className="fld">
          <label htmlFor="cp-new">Contraseña nueva</label>
          <input id="cp-new" type={show ? 'text' : 'password'} autoComplete="new-password" value={pw} onChange={(e) => setPw(e.target.value)} aria-describedby="cp-rules" />
        </div>
        <div className="fld">
          <label htmlFor="cp-new2">Repite la contraseña nueva</label>
          <input id="cp-new2" type={show ? 'text' : 'password'} autoComplete="new-password" value={pw2} onChange={(e) => setPw2(e.target.value)} />
        </div>
        <ul id="cp-rules" aria-label="Requisitos de la contraseña" style={{ listStyle: 'none', padding: 0, margin: '0 0 12px', display: 'grid', gap: 4, fontSize: 12.5 }}>
          {rules.map((r) => (
            <li key={r.label} className="row" style={{ gap: 6, color: r.ok ? 'var(--ok)' : 'var(--text-3)' }}>
              <Icon name={r.ok ? 'check' : 'x'} size="xs" />
              {r.label}
            </li>
          ))}
        </ul>
        <label className="row" style={{ gap: 6, fontSize: 12.5, marginBottom: 12, cursor: 'pointer' }}>
          <input type="checkbox" checked={show} onChange={(e) => setShow(e.target.checked)} />
          Mostrar contraseñas
        </label>
        {err ? (
          <div className="auth-err" role="alert">
            <Icon name="alert" size="sm" />
            <span>{err}</span>
          </div>
        ) : null}
        <div className="row" style={{ justifyContent: 'flex-end', gap: 8 }}>
          <button type="button" className="btn" onClick={onClose}>
            Cancelar
          </button>
          <button type="submit" className="btn pri" disabled={busy}>
            <Icon name="key" size="sm" />
            {busy ? 'Guardando…' : 'Guardar contraseña'}
          </button>
        </div>
      </form>
    </Modal>
  );
}
