'use client';
import { useEffect, useRef, useState, type FormEvent } from 'react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import type { EmailOtpType } from '@supabase/supabase-js';
import { Icon } from '@/components/Icon';
import { Watch } from '@/components/Watch';
import { supabase } from '@/lib/supabase/client';
import { SUPABASE_CONFIGURED } from '@/lib/env';
import { errMsg } from '@/lib/format';

// Acceptance page for links sent by the Edge Function admin-users:
//   ?token_hash=…&type=invite|recovery   (our emails; verified with verifyOtp only when the person submits, so
//                                         link scanners that open the page do not burn the one-time token)
//   ?code=…                              (PKCE redirect, if a link ever comes that way)
//   #access_token=…&refresh_token=…      (implicit redirect from the Supabase verify endpoint)
//   #error=…&error_code=otp_expired      (expired/used link redirected by Supabase)

type Phase = 'checking' | 'form' | 'invalid' | 'done';
const MIN_LEN = 10;
const OTP_TYPES: EmailOtpType[] = ['invite', 'recovery', 'magiclink', 'signup', 'email'];

function friendly(e: unknown): string {
  const m = errMsg(e);
  if (/expired|invalid|not found|otp/i.test(m) && !/password/i.test(m)) return 'El enlace venció o ya se usó. Pide que te reenvíen la invitación desde Kenex.';
  if (/same.*password|different from the old/i.test(m)) return 'La contraseña nueva debe ser distinta de la anterior.';
  if (/weak|pwned|password.*(short|least)/i.test(m)) return 'La contraseña es muy débil. Usa al menos 10 caracteres con letras y números.';
  if (/rate limit/i.test(m)) return 'Demasiados intentos. Espera un momento y vuelve a intentarlo.';
  if (/aal2|mfa/i.test(m)) return 'Tu cuenta tiene verificación en dos pasos: entra desde la página de inicio de sesión y cámbiala allí.';
  return m;
}

export function BienvenidaForm() {
  const [phase, setPhase] = useState<Phase>('checking');
  const [kind, setKind] = useState<'invite' | 'recovery'>('invite');
  const [email, setEmail] = useState<string | null>(null);
  const [pw, setPw] = useState('');
  const [pw2, setPw2] = useState('');
  const [show, setShow] = useState(false);
  const [err, setErr] = useState('');
  const [busy, setBusy] = useState(false);
  const router = useRouter();
  const pending = useRef<{ tokenHash: string; type: EmailOtpType } | null>(null);

  useEffect(() => {
    let cancelled = false;
    (async () => {
      const done = (p: Phase, e = '') => {
        if (cancelled) return;
        setErr(e);
        setPhase(p);
      };
      if (!SUPABASE_CONFIGURED) return done('invalid', 'Supabase aún no está configurado en este entorno.');
      const sb = supabase();
      const q = new URLSearchParams(window.location.search);
      const h = new URLSearchParams(window.location.hash.replace(/^#/, ''));
      const type = (q.get('type') ?? h.get('type') ?? 'invite') as EmailOtpType;
      setKind(type === 'recovery' ? 'recovery' : 'invite');

      const linkError = h.get('error_description') ?? q.get('error_description') ?? h.get('error') ?? q.get('error');
      if (linkError) return done('invalid', /expired|invalid/i.test(linkError) ? 'El enlace venció o ya se usó. Pide que te reenvíen la invitación desde Kenex.' : linkError.replace(/\+/g, ' '));

      try {
        const tokenHash = q.get('token_hash');
        if (tokenHash) {
          if (!OTP_TYPES.includes(type)) return done('invalid', 'El enlace no es válido.');
          pending.current = { tokenHash, type };
          return done('form');
        }
        const code = q.get('code');
        if (code) {
          const { error } = await sb.auth.exchangeCodeForSession(code);
          if (error) throw error;
        } else if (h.get('access_token') && h.get('refresh_token')) {
          const { error } = await sb.auth.setSession({ access_token: h.get('access_token')!, refresh_token: h.get('refresh_token')! });
          if (error) throw error;
        }
        // Remove tokens from the address bar (and from any later Referer).
        window.history.replaceState(null, '', window.location.pathname + (type === 'recovery' ? '?type=recovery' : ''));
        const { data } = await sb.auth.getUser();
        if (!data.user) return done('invalid', 'Abre el enlace del correo de invitación para crear tu contraseña.');
        if (!cancelled) setEmail(data.user.email ?? null);
        done('form');
      } catch (e) {
        done('invalid', friendly(e));
      }
    })();
    return () => {
      cancelled = true;
    };
  }, []);

  const rules = [
    { ok: pw.length >= MIN_LEN, label: `Mínimo ${MIN_LEN} caracteres` },
    { ok: /\p{L}/u.test(pw), label: 'Al menos una letra' },
    { ok: /\d/.test(pw), label: 'Al menos un número' },
    { ok: pw.length > 0 && pw === pw2, label: 'Las dos contraseñas coinciden' },
  ];
  const valid = rules.every((r) => r.ok);

  async function onSubmit(e: FormEvent) {
    e.preventDefault();
    setErr('');
    if (!valid) return setErr('Revisa los requisitos de la contraseña.');
    setBusy(true);
    try {
      const sb = supabase();
      if (pending.current) {
        const { data, error } = await sb.auth.verifyOtp({ token_hash: pending.current.tokenHash, type: pending.current.type });
        if (error) throw error;
        pending.current = null;
        window.history.replaceState(null, '', window.location.pathname + (kind === 'recovery' ? '?type=recovery' : ''));
        setEmail(data.user?.email ?? null);
      }
      const { error } = await sb.auth.updateUser({ password: pw });
      if (error) throw error;
      // Mark the invitation as accepted (best effort: the admin list also detects it on its own).
      await sb.functions.invoke('admin-users', { body: { action: 'accept' } }).catch(() => null);
      setPhase('done');
      setTimeout(() => router.replace('/inbox'), 900);
    } catch (e2) {
      const m = friendly(e2);
      setErr(m);
      if (/venció o ya se usó/.test(m)) setPhase('invalid');
    } finally {
      setBusy(false);
    }
  }

  const title = kind === 'recovery' ? 'Crea tu contraseña nueva' : 'Crea tu contraseña';

  return (
    <div className="auth-scroll">
      <div className="auth-wrap">
        <section className="auth-art">
          <div className="auth-brand">
            <span className="wordmark" aria-label="Kenex">
              ken<b>e</b>x
            </span>
            <small>Service</small>
          </div>
          <h1>{kind === 'recovery' ? 'Vuelve a entrar a Kenex Service.' : 'Te damos la bienvenida a Kenex Service.'}</h1>
          <p>WhatsApp, Instagram y chat web de Cubitt y Casio en un solo inbox. La IA atiende primero y el equipo recibe lo que necesita una persona, con el contexto completo.</p>
          <div className="auth-watches" aria-hidden="true">
            <Watch caseC="#26346E" strapC="#26346E" shape="square" size={118} />
            <Watch caseC="#18181B" strapC="#4B5B3A" shape="octa" size={136} />
            <Watch caseC="#C9CCD3" strapC="#D9B3A6" shape="round" size={118} />
          </div>
        </section>
        <section className="auth-pane">
          <div className="auth-card">
            {phase === 'checking' ? (
              <p className="muted" role="status">
                Revisando tu enlace…
              </p>
            ) : phase === 'invalid' ? (
              <>
                <div className="auth-ico">
                  <Icon name="alert" size="lg" />
                </div>
                <h2>No pudimos abrir tu enlace</h2>
                <p className="muted">{err || 'El enlace no es válido.'}</p>
                <p className="auth-note">
                  <Icon name="info" size="xs" />
                  <span>Cada enlace sirve una sola vez y vence en poco tiempo. Quien te invitó puede reenviártelo desde Kenex → Usuarios.</span>
                </p>
                <Link className="btn lg" href="/login" style={{ marginTop: 14 }}>
                  Ir a iniciar sesión
                </Link>
              </>
            ) : phase === 'done' ? (
              <>
                <div className="auth-ico">
                  <Icon name="check" size="lg" />
                </div>
                <h2>Listo, ya tienes acceso</h2>
                <p className="muted" role="status">
                  Entrando a tu inbox…
                </p>
              </>
            ) : (
              <>
                <div className="auth-ico">
                  <Icon name="key" size="lg" />
                </div>
                <h2>{title}</h2>
                <p className="muted">{email ? <>Para tu usuario <b>{email}</b>.</> : 'Con ella entrarás a Kenex con tu correo.'}</p>
                <form onSubmit={onSubmit} noValidate>
                  {email ? <input type="email" name="username" autoComplete="username" value={email} readOnly hidden /> : null}
                  <div className="fld">
                    <div className="between">
                      <label htmlFor="bv-pw">Contraseña</label>
                      <button type="button" className="lnk" onClick={() => setShow((v) => !v)} style={{ fontSize: 12 }}>
                        {show ? 'Ocultar' : 'Mostrar'}
                      </button>
                    </div>
                    <input id="bv-pw" type={show ? 'text' : 'password'} autoComplete="new-password" value={pw} onChange={(e) => setPw(e.target.value)} autoFocus aria-describedby="bv-rules" />
                  </div>
                  <div className="fld">
                    <label htmlFor="bv-pw2">Repite la contraseña</label>
                    <input id="bv-pw2" type={show ? 'text' : 'password'} autoComplete="new-password" value={pw2} onChange={(e) => setPw2(e.target.value)} />
                  </div>
                  <ul id="bv-rules" aria-label="Requisitos de la contraseña" style={{ listStyle: 'none', padding: 0, margin: '0 0 14px', display: 'grid', gap: 4 }}>
                    {rules.map((r) => (
                      <li key={r.label} className="row" style={{ gap: 7, fontSize: 12.5, color: r.ok ? 'var(--ok)' : 'var(--text-3)' }}>
                        <Icon name={r.ok ? 'check' : 'info'} size="xs" />
                        <span>{r.label}</span>
                      </li>
                    ))}
                  </ul>
                  {err ? (
                    <div className="auth-err" role="alert">
                      <Icon name="alert" size="sm" />
                      <span>{err}</span>
                    </div>
                  ) : null}
                  <button className="btn pri lg" type="submit" disabled={busy || !valid}>
                    {busy ? 'Guardando…' : 'Guardar y entrar'}
                  </button>
                </form>
                <p className="auth-note">
                  <Icon name="shield" size="xs" />
                  <span>No compartas tu contraseña con nadie. Kenex nunca te la pedirá por correo, chat ni teléfono.</span>
                </p>
              </>
            )}
          </div>
          <div className="auth-foot faint">
            <Icon name="shield" size="xs" />
            Acceso solo para el equipo de Kenex
          </div>
        </section>
      </div>
    </div>
  );
}
