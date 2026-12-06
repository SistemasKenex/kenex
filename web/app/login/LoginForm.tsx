'use client';
import { useRef, useState, type FormEvent } from 'react';
import { Icon } from '@/components/Icon';
import { Watch } from '@/components/Watch';
import { supabase } from '@/lib/supabase/client';
import { SUPABASE_CONFIGURED } from '@/lib/env';
import { errMsg } from '@/lib/format';

type Step = 'pw' | 'magic' | '2fa';

/** Where to go after signing in: only a path of this same site. Resolving it against our origin catches tricks like
 *  "/\\evil.com" or "//evil.com" that a plain startsWith('/') check lets through (0447 audit). */
function nextPath(): string {
  const n = new URLSearchParams(window.location.search).get('next');
  if (!n || !n.startsWith('/') || n.includes('\\')) return '/inbox';
  try {
    const u = new URL(n, window.location.origin);
    return u.origin === window.location.origin ? u.pathname + u.search + u.hash : '/inbox';
  } catch {
    return '/inbox';
  }
}
function friendly(e: unknown): string {
  const m = errMsg(e);
  if (/invalid login credentials/i.test(m)) return 'Correo o contraseña incorrectos.';
  if (/email not confirmed/i.test(m)) return 'Tu correo aún no está confirmado.';
  if (/invalid.*(code|totp)/i.test(m)) return 'El código no es válido. Revisa tu app de autenticación.';
  if (/rate limit/i.test(m)) return 'Demasiados intentos. Espera un momento y vuelve a intentarlo.';
  return m;
}

export function LoginForm() {
  const [step, setStep] = useState<Step>('pw');
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [err, setErr] = useState('');
  const [busy, setBusy] = useState(false);
  const [code, setCode] = useState(['', '', '', '', '', '']);
  const factorId = useRef<string | null>(null);
  const otpRefs = useRef<(HTMLInputElement | null)[]>([]);

  async function afterPassword() {
    // Admin and supervisor must confirm with TOTP (PLAN §5b.1) when they have a verified factor.
    const sb = supabase();
    const aal = await sb.auth.mfa.getAuthenticatorAssuranceLevel();
    if (aal.data && aal.data.nextLevel === 'aal2' && aal.data.currentLevel !== 'aal2') {
      const f = await sb.auth.mfa.listFactors();
      const totp = f.data?.totp?.find((x) => x.status === 'verified');
      if (totp) {
        factorId.current = totp.id;
        setStep('2fa');
        setTimeout(() => otpRefs.current[0]?.focus(), 30);
        return;
      }
    }
    window.location.href = nextPath();
  }

  async function onSubmit(e: FormEvent) {
    e.preventDefault();
    setErr('');
    if (!SUPABASE_CONFIGURED) return setErr('Supabase aún no está configurado en este entorno.');
    if (!email.trim() || !password) return setErr('Escribe tu correo y tu contraseña.');
    setBusy(true);
    try {
      const { error } = await supabase().auth.signInWithPassword({ email: email.trim(), password });
      if (error) throw error;
      await afterPassword();
    } catch (e2) {
      setErr(friendly(e2));
    } finally {
      setBusy(false);
    }
  }

  async function sendMagic() {
    setErr('');
    if (!SUPABASE_CONFIGURED) return setErr('Supabase aún no está configurado en este entorno.');
    if (!email.trim()) return setErr('Escribe tu correo para enviarte el enlace.');
    setBusy(true);
    try {
      const { error } = await supabase().auth.signInWithOtp({
        email: email.trim(),
        options: { shouldCreateUser: false, emailRedirectTo: `${window.location.origin}${nextPath()}` },
      });
      if (error) throw error;
      setStep('magic');
    } catch (e2) {
      setErr(friendly(e2));
    } finally {
      setBusy(false);
    }
  }

  async function verify2fa() {
    setErr('');
    const c = code.join('');
    if (c.length !== 6 || !factorId.current) return setErr('Escribe los 6 dígitos.');
    setBusy(true);
    try {
      const { error } = await supabase().auth.mfa.challengeAndVerify({ factorId: factorId.current, code: c });
      if (error) throw error;
      window.location.href = nextPath();
    } catch (e2) {
      setErr(friendly(e2));
    } finally {
      setBusy(false);
    }
  }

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
          <h1>Atención al cliente de Cubitt y Casio, en un solo lugar.</h1>
          <p>WhatsApp, Instagram y chat web. La IA atiende primero y el equipo recibe lo que necesita una persona, con el contexto completo.</p>
          <ul className="auth-feats">
            <li>
              <span className="afi">
                <Icon name="inbox" size="sm" />
              </span>
              <span>
                <b>Un solo inbox</b> para las dos marcas y los tres canales
              </span>
            </li>
            <li>
              <span className="afi">
                <Icon name="spark" size="sm" />
              </span>
              <span>
                <b>IA con Shopify y Odoo</b>: catálogo, pedidos y garantías en la misma conversación
              </span>
            </li>
            <li>
              <span className="afi">
                <Icon name="users" size="sm" />
              </span>
              <span>
                <b>Reparto justo</b> por turnos, colas y tope de cada asesor
              </span>
            </li>
          </ul>
          <div className="auth-watches" aria-hidden="true">
            <Watch caseC="#26346E" strapC="#26346E" shape="square" size={118} />
            <Watch caseC="#18181B" strapC="#4B5B3A" shape="octa" size={136} />
            <Watch caseC="#C9CCD3" strapC="#D9B3A6" shape="round" size={118} />
          </div>
          <div className="auth-c">
            <span className="flag">VE</span>Venezuela<span className="faint">· Panamá y Colombia próximamente</span>
          </div>
        </section>
        <section className="auth-pane">
          <div className="auth-card">
            {step === 'pw' ? (
              <>
                <h2>Inicia sesión</h2>
                <p className="muted">Con tu correo del equipo Kenex.</p>
                <form onSubmit={onSubmit} noValidate>
                  <div className="fld">
                    <label htmlFor="lg-email">Correo</label>
                    <input id="lg-email" type="email" autoComplete="username" placeholder="nombre@empresa.com" value={email} onChange={(e) => setEmail(e.target.value)} autoFocus />
                  </div>
                  <div className="fld">
                    <div className="between">
                      <label htmlFor="lg-pw">Contraseña</label>
                    </div>
                    <input id="lg-pw" type="password" autoComplete="current-password" placeholder="••••••••" value={password} onChange={(e) => setPassword(e.target.value)} />
                  </div>
                  {err ? (
                    <div className="auth-err" role="alert">
                      <Icon name="alert" size="sm" />
                      <span>{err}</span>
                    </div>
                  ) : null}
                  <button className="btn pri lg" type="submit" disabled={busy}>
                    {busy ? 'Entrando…' : 'Entrar'}
                  </button>
                </form>
                <div className="or">
                  <span>o</span>
                </div>
                <button className="btn lg" type="button" onClick={sendMagic} disabled={busy}>
                  <Icon name="mail" size="sm" />
                  Enviarme un enlace mágico
                </button>
              </>
            ) : step === 'magic' ? (
              <>
                <button className="lnk back" onClick={() => setStep('pw')}>
                  ← Volver
                </button>
                <div className="auth-ico">
                  <Icon name="mail" size="lg" />
                </div>
                <h2>Revisa tu correo</h2>
                <p className="muted">
                  Enviamos un enlace de acceso a <b>{email}</b>. Sirve una sola vez y vence pronto.
                </p>
                <p className="auth-note">
                  <Icon name="info" size="xs" />
                  <span>
                    ¿No llegó? Revisa spam o{' '}
                    <button className="lnk" onClick={sendMagic}>
                      reenvíalo
                    </button>
                    .
                  </span>
                </p>
              </>
            ) : (
              <>
                <button
                  className="lnk back"
                  onClick={async () => {
                    await supabase().auth.signOut();
                    setStep('pw');
                    setCode(['', '', '', '', '', '']);
                  }}
                >
                  ← Volver
                </button>
                <div className="auth-ico">
                  <Icon name="shield" size="lg" />
                </div>
                <h2>Verificación en dos pasos</h2>
                <p className="muted">Escribe el código de 6 dígitos de tu app de autenticación.</p>
                <div className="otp" role="group" aria-label="Código de 6 dígitos">
                  {code.map((d, i) => (
                    <input
                      key={i}
                      ref={(el) => {
                        otpRefs.current[i] = el;
                      }}
                      inputMode="numeric"
                      autoComplete="one-time-code"
                      maxLength={6}
                      aria-label={`Dígito ${i + 1}`}
                      value={d}
                      onChange={(e) => {
                        const digits = e.target.value.replace(/\D/g, '');
                        const next = [...code];
                        if (digits.length > 1) {
                          digits.slice(0, 6 - i).split('').forEach((ch, j) => (next[i + j] = ch));
                          setCode(next);
                          otpRefs.current[Math.min(5, i + digits.length)]?.focus();
                          return;
                        }
                        next[i] = digits;
                        setCode(next);
                        if (digits && i < 5) otpRefs.current[i + 1]?.focus();
                      }}
                      onKeyDown={(e) => {
                        if (e.key === 'Backspace' && !code[i] && i > 0) otpRefs.current[i - 1]?.focus();
                        if (e.key === 'Enter') verify2fa();
                      }}
                    />
                  ))}
                </div>
                {err ? (
                  <div className="auth-err" role="alert">
                    <Icon name="alert" size="sm" />
                    <span>{err}</span>
                  </div>
                ) : null}
                <button className="btn pri lg" onClick={verify2fa} disabled={busy}>
                  {busy ? 'Verificando…' : 'Verificar y entrar'}
                </button>
              </>
            )}
          </div>
          <div className="auth-foot faint">
            <Icon name="shield" size="xs" />
            Acceso solo para el equipo de Kenex · Venezuela
          </div>
        </section>
      </div>
    </div>
  );
}
