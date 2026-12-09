'use client';
// «Cambiar mi contraseña» from the user menu. Re-checks the current password before updating it, so an open
// session left on a shared computer is not enough to take the account over.
import { useState, type FormEvent } from 'react';
import { Icon } from '../Icon';
import { Modal, PasswordInput, PasswordRules } from '../ui';
import { supabase } from '@/lib/supabase/client';
import { passwordOk, passwordRules } from '@/lib/password';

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
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState('');
  const rules = passwordRules(pw, pw2);

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    setErr('');
    if (!cur) return setErr('Escribe tu contraseña actual.');
    if (!passwordOk(pw, pw2)) return setErr('Revisa los requisitos de la contraseña nueva.');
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
          <PasswordInput id="cp-cur" autoComplete="current-password" value={cur} onChange={(e) => setCur(e.target.value)} autoFocus />
        </div>
        <div className="fld">
          <label htmlFor="cp-new">Contraseña nueva</label>
          <PasswordInput id="cp-new" autoComplete="new-password" value={pw} onChange={(e) => setPw(e.target.value)} aria-describedby="cp-rules" />
        </div>
        <div className="fld">
          <label htmlFor="cp-new2">Repite la contraseña nueva</label>
          <PasswordInput id="cp-new2" autoComplete="new-password" value={pw2} onChange={(e) => setPw2(e.target.value)} />
        </div>
        <PasswordRules id="cp-rules" rules={rules} />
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
